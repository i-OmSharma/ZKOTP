import { redis } from "../config/upstashRedis.js";
import { User, type ILoginLocation } from "../model/User.js";

export type RiskLevel = "HIGH" | "MEDIUM" | "LOW" | "NONE";

export interface GeoLocation {
  ip: string;
  country: string;
  countryCode: string;
  region: string;
  regionName: string;
  city: string;
  lat: number;
  lon: number;
  isp: string;
}

export interface GeoRiskResult {
  riskLevel: RiskLevel;
  isRisky: boolean;
  riskReason: string | null;
  currentLocation: GeoLocation | null;
  previousLocation: ILoginLocation | null;
}

function isPrivateIP(ip: string): boolean {
  return (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip.startsWith("192.168.") ||
    ip.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

async function fetchGeoLocation(ip: string): Promise<GeoLocation | null> {
  const isPrivate = isPrivateIP(ip);
  const url = isPrivate
    ? "http://ip-api.com/json/?fields=status,country,countryCode,region,regionName,city,lat,lon,isp,query"
    : `http://ip-api.com/json/${ip}?fields=status,country,countryCode,region,regionName,city,lat,lon,isp,query`;

  const cacheKey = `geo:cache:${isPrivate ? "self" : ip}`;
  try {
    const cached = await redis.get<string>(cacheKey);
    if (cached) return JSON.parse(cached) as GeoLocation;
  } catch { /* cache miss */ }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;

    const data = await res.json() as Record<string, unknown>;
    if (data.status !== "success") return null;

    const geo: GeoLocation = {
      ip:          String(data.query      ?? ip),
      country:     String(data.country     ?? "Unknown"),
      countryCode: String(data.countryCode ?? "??"),
      region:      String(data.region      ?? "Unknown"),
      regionName:  String(data.regionName  ?? "Unknown"),
      city:        String(data.city        ?? "Unknown"),
      lat:         Number(data.lat ?? 0),
      lon:         Number(data.lon ?? 0),
      isp:         String(data.isp ?? "Unknown"),
    };

    try {
      await redis.set(cacheKey, JSON.stringify(geo), { ex: 900 });
    } catch { /* non-critical */ }

    console.log(`[GeoService] Detected: ${geo.city}, ${geo.regionName}, ${geo.country} (IP: ${geo.ip})`);
    return geo;
  } catch (err: unknown) {
    clearTimeout(timer);
    if (err instanceof Error && err.name !== "AbortError") {
      console.error("[GeoService] Fetch error:", err.message);
    }
    return null;
  }
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
    Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function assessGeoRisk(userId: string, currentIp: string): Promise<GeoRiskResult> {
  const currentLocation = await fetchGeoLocation(currentIp);
  const userDoc = await User.findById(userId).select("lastLoginLocation").lean();
  const previousLocation = userDoc?.lastLoginLocation ?? null;

  let riskLevel: RiskLevel = "NONE";
  let riskReason: string | null = null;

  const skipRisk =
    !currentLocation ||
    !previousLocation ||
    previousLocation.countryCode === "??";

  if (!skipRisk && currentLocation && previousLocation) {
    if (currentLocation.countryCode !== previousLocation.countryCode) {
      riskLevel  = "HIGH";
      riskReason = `Login from new country: ${currentLocation.country} (previously ${previousLocation.country})`;
    } else if (currentLocation.region !== previousLocation.region) {
      riskLevel  = "MEDIUM";
      riskReason = `Login from new region: ${currentLocation.regionName} (previously ${previousLocation.regionName})`;
    } else {
      const dist = haversineKm(
        currentLocation.lat, currentLocation.lon,
        previousLocation.lat, previousLocation.lon
      );
      if (dist > 1000) {
        riskLevel  = "MEDIUM";
        riskReason = `Login from distant location: ${currentLocation.city} (~${Math.round(dist)}km away)`;
      } else if (dist > 500) {
        riskLevel  = "LOW";
        riskReason = `Login from different city: ${currentLocation.city}`;
      }
    }
  }

  if (currentLocation) {
    const locationUpdate: ILoginLocation = {
      country:     currentLocation.country,
      countryCode: currentLocation.countryCode,
      region:      currentLocation.region,
      regionName:  currentLocation.regionName,
      city:        currentLocation.city,
      lat:         currentLocation.lat,
      lon:         currentLocation.lon,
      ip:          currentLocation.ip,
      updatedAt:   new Date(),
    };
    User.findByIdAndUpdate(userId, { lastLoginLocation: locationUpdate }).catch(
      (e) => console.error("[GeoService] Failed to update location in DB:", e)
    );
  }

  return {
    riskLevel,
    isRisky: riskLevel === "HIGH" || riskLevel === "MEDIUM",
    riskReason,
    currentLocation,
    previousLocation,
  };
}
