import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { userAPI, authHelpers, transactionAPI } from "../services/api";
import { VerifyContactOverlay } from "./VerifyContactOverlay";

function TxModal({ tx, currentUser, onClose }) {
  if (!tx) return null;
  const isDebit      = currentUser && tx.sender?.email === currentUser.email;
  const counterparty = isDebit ? tx.recipient : tx.sender;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ backdropFilter: "blur(6px)", backgroundColor: "rgba(0,0,0,0.45)" }}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-semibold text-gray-800">Transaction Details</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
        </div>

        <div className={`rounded-xl p-5 mb-5 text-center ${isDebit ? "bg-red-50" : "bg-green-50"}`}>
          <p className={`text-3xl font-bold ${isDebit ? "text-red-600" : "text-green-600"}`}>
            {isDebit ? "−" : "+"} ₹{Number(tx.amount).toLocaleString("en-IN")}
          </p>
          <p className={`text-sm mt-1 font-medium ${isDebit ? "text-red-500" : "text-green-500"}`}>
            {isDebit ? "Sent" : "Received"}
          </p>
        </div>

        <div className="space-y-3 text-sm">
          <Row label={isDebit ? "To" : "From"}>
            <p className="font-semibold text-gray-800">{counterparty?.name ?? "—"}</p>
            <p className="text-xs text-gray-400 font-mono">{counterparty?.accountNumber ?? "—"}</p>
            <p className="text-xs text-gray-400">{counterparty?.email ?? "—"}</p>
          </Row>
          <Row label="Status">
            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
              tx.status === "completed" ? "bg-green-50 text-green-700"
              : tx.status === "failed"  ? "bg-red-50 text-red-700"
              : "bg-yellow-50 text-yellow-700"
            }`}>{tx.status}</span>
          </Row>
          <Row label="Date">
            {new Date(tx.createdAt).toLocaleString("en-IN", {
              day: "2-digit", month: "short", year: "numeric",
              hour: "2-digit", minute: "2-digit",
            })}
          </Row>
          <Row label="Transaction ID">
            <span className="font-mono text-xs text-gray-600">{tx.transactionId}</span>
          </Row>
        </div>

        <button
          onClick={onClose}
          className="mt-6 w-full py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium rounded-xl transition text-sm"
        >
          Close
        </button>
      </div>
    </div>
  );
}

function Row({ label, children }) {
  return (
    <div className="flex justify-between items-start gap-4">
      <span className="text-gray-500 shrink-0">{label}</span>
      <div className="text-right">{children}</div>
    </div>
  );
}

export function Home() {
  const navigate = useNavigate();

  const [loading,           setLoading]           = useState(true);
  const [user,              setUser]              = useState(null);
  const [balance,           setBalance]           = useState(0);
  const [transactions,      setTransactions]      = useState([]);
  const [showVerifyOverlay, setShowVerifyOverlay] = useState(false);
  const [selectedTx,        setSelectedTx]        = useState(null);

  useEffect(() => {
    if (!authHelpers.isAuthenticated()) {
      navigate("/");
      return;
    }

    loadHomeData();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadHomeData = async () => {
    try {
      setLoading(true);

      //  Profile
      const profile = await userAPI.getProfile();
      setUser(profile);

      // Show overlay if either contact is unverified
      if (!profile.emailVerified || !profile.phoneVerified) {
        setShowVerifyOverlay(true);
      }

      //  Balance
      const bal = await userAPI.getBalance();
      setBalance(bal.balance);

      //  Transactions
      const tx = await transactionAPI.getHistory();
      setTransactions(tx.transactions || []);
    } catch {
      // Any auth / API error → logout
      authHelpers.logout();
      navigate("/");
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen bg-gray-50 items-center justify-center">
        Loading...
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-gray-50">
      <main className="flex-1 p-6">
        <h1 className="text-2xl font-semibold">
          Welcome{user?.name ? `, ${user.name}` : ""}
        </h1>
        <p className="text-gray-500 mb-4">
          Access & manage your account and transactions efficiently.
        </p>

        {/* Balance */}
        <div className="bg-white shadow rounded-xl p-6 mb-6 flex items-center justify-between">
          <div>
            <p className="text-gray-500">Bank Account</p>
            <h2 className="text-2xl font-bold">₹{balance.toFixed(2)}</h2>
          </div>
          <div className="w-20 h-20 border-4 border-blue-500 rounded-full flex items-center justify-center font-semibold text-lg">
            💰
          </div>
        </div>

        {/* Navigate button */}
        <button
          onClick={() => navigate("/transfer")}
          className="mb-4 px-4 py-2 cursor-pointer hover:bg-blue-500 rounded-lg bg-blue-600 text-white"
        >
          Make Payment
        </button>

        {/* Verify contact overlay */}
        {showVerifyOverlay && user && (
          <VerifyContactOverlay
            user={user}
            onComplete={() => setShowVerifyOverlay(false)}
          />
        )}

        {/* Recent Transactions section */}
        <div>
          <h2 className="text-lg font-semibold mb-2">Recent Transactions</h2>
          <p className="text-gray-400 text-xs mb-3">Click any row for details.</p>
          <div className="bg-white shadow rounded-xl overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="border-b text-gray-500 text-xs uppercase tracking-wide">
                <tr>
                  <th className="px-4 py-3 text-left">Transaction ID</th>
                  <th className="px-4 py-3 text-left">Counterparty</th>
                  <th className="px-4 py-3 text-left">Amount</th>
                  <th className="px-4 py-3 text-left">Status</th>
                  <th className="px-4 py-3 text-left">Date</th>
                  <th className="px-4 py-3 text-left">Type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {transactions.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="text-center text-gray-400 py-8">
                      No transactions yet
                    </td>
                  </tr>
                ) : (
                  transactions.map((t) => {
                    const isDebit      = t.sender?.email === user?.email;
                    const counterparty = isDebit ? t.recipient : t.sender;
                    return (
                      <tr
                        key={t.transactionId}
                        onClick={() => setSelectedTx(t)}
                        className="hover:bg-blue-50 cursor-pointer transition-colors"
                      >
                        <td className="px-4 py-3 font-mono text-xs text-gray-500">{t.transactionId}</td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-gray-800">{counterparty?.name ?? "—"}</p>
                          <p className="text-xs text-gray-400 font-mono">{counterparty?.accountNumber ?? "—"}</p>
                        </td>
                        <td className="px-4 py-3 font-semibold">
                          {isDebit
                            ? <span className="text-red-600">− ₹{t.amount}</span>
                            : <span className="text-green-600">+ ₹{t.amount}</span>}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                            t.status === "completed" ? "bg-green-50 text-green-700"
                            : t.status === "failed"  ? "bg-red-50 text-red-700"
                            : "bg-yellow-50 text-yellow-700"
                          }`}>{t.status}</span>
                        </td>
                        <td className="px-4 py-3 text-gray-500">
                          {new Date(t.createdAt).toLocaleDateString("en-IN", {
                            day: "2-digit", month: "short", year: "numeric",
                          })}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                            isDebit ? "bg-red-50 text-red-600" : "bg-green-50 text-green-600"
                          }`}>{isDebit ? "Debit" : "Credit"}</span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </main>

      <TxModal tx={selectedTx} currentUser={user} onClose={() => setSelectedTx(null)} />
    </div>
  );
}
