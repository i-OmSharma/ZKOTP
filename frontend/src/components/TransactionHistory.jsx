import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { transactionAPI, authHelpers, userAPI } from "../services/api";

function StatusBadge({ status }) {
  const map = {
    completed: "bg-green-50 text-green-700",
    failed:    "bg-red-50 text-red-700",
    cancelled: "bg-gray-100 text-gray-500",
  };
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${map[status] ?? "bg-yellow-50 text-yellow-700"}`}>
      {status}
    </span>
  );
}

function TransactionModal({ tx, currentUser, onClose }) {
  if (!tx) return null;

  const isDebit = currentUser && tx.sender?.email === currentUser.email;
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
        {/* Header */}
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-semibold text-gray-800">Transaction Details</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 text-xl font-light leading-none"
          >
            ×
          </button>
        </div>

        {/* Amount */}
        <div className={`rounded-xl p-5 mb-5 text-center ${isDebit ? "bg-red-50" : "bg-green-50"}`}>
          <p className={`text-3xl font-bold ${isDebit ? "text-red-600" : "text-green-600"}`}>
            {isDebit ? "−" : "+"} ₹{Number(tx.amount).toLocaleString("en-IN")}
          </p>
          <p className={`text-sm mt-1 font-medium ${isDebit ? "text-red-500" : "text-green-500"}`}>
            {isDebit ? "Debit" : "Credit"}
          </p>
        </div>

        {/* Details */}
        <div className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span className="text-gray-500">Transaction ID</span>
            <span className="font-mono text-xs text-gray-700">{tx.transactionId}</span>
          </div>

          <div className="flex justify-between">
            <span className="text-gray-500">{isDebit ? "Recipient" : "Sender"}</span>
            <div className="text-right">
              <p className="font-semibold text-gray-800">{counterparty?.name ?? "—"}</p>
              <p className="text-xs text-gray-400 font-mono">{counterparty?.accountNumber ?? "—"}</p>
            </div>
          </div>

          <div className="flex justify-between">
            <span className="text-gray-500">{isDebit ? "Recipient Email" : "Sender Email"}</span>
            <span className="text-gray-700">{counterparty?.email ?? "—"}</span>
          </div>

          <div className="flex justify-between">
            <span className="text-gray-500">Status</span>
            <StatusBadge status={tx.status} />
          </div>

          <div className="flex justify-between">
            <span className="text-gray-500">Date</span>
            <span className="text-gray-700">
              {new Date(tx.createdAt).toLocaleString("en-IN", {
                day: "2-digit", month: "short", year: "numeric",
                hour: "2-digit", minute: "2-digit",
              })}
            </span>
          </div>

          <div className="flex justify-between">
            <span className="text-gray-500">Type</span>
            <span className="text-gray-700 capitalize">{tx.type}</span>
          </div>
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

export function TransactionHistory() {
  const navigate = useNavigate();

  const [transactions, setTransactions] = useState([]);
  const [loading,      setLoading]      = useState(true);
  const [error,        setError]        = useState("");
  const [currentUser,  setCurrentUser]  = useState(null);
  const [page,         setPage]         = useState(1);
  const [hasMore,      setHasMore]      = useState(true);
  const [selected,     setSelected]     = useState(null);

  const LIMIT = 10;

  useEffect(() => {
    if (!authHelpers.isAuthenticated()) {
      navigate("/", { replace: true });
      return;
    }

    const init = async () => {
      try {
        const [profile, txData] = await Promise.all([
          userAPI.getProfile(),
          transactionAPI.getHistory(1, LIMIT),
        ]);
        setCurrentUser(profile);
        setTransactions(txData.transactions || []);
        setHasMore((txData.transactions || []).length === LIMIT);
      } catch {
        authHelpers.logout();
        navigate("/", { replace: true });
      } finally {
        setLoading(false);
      }
    };

    init();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = async () => {
    const nextPage = page + 1;
    try {
      const txData = await transactionAPI.getHistory(nextPage, LIMIT);
      const newer = txData.transactions || [];
      setTransactions((prev) => [...prev, ...newer]);
      setHasMore(newer.length === LIMIT);
      setPage(nextPage);
    } catch (err) {
      setError(err.message || "Failed to load more transactions.");
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        Loading…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <h2 className="text-2xl font-bold text-gray-800 mb-1">Transaction History</h2>
      <p className="text-gray-500 text-sm mb-6">Click any row to view details.</p>

      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
          {error}
        </div>
      )}

      <div className="bg-white rounded-2xl shadow overflow-x-auto">
        <table className="min-w-full">
          <thead className="border-b text-gray-600 text-sm">
            <tr>
              <th className="px-4 py-3 text-left">Transaction ID</th>
              <th className="px-4 py-3 text-left">Counterparty</th>
              <th className="px-4 py-3 text-left">Amount (₹)</th>
              <th className="px-4 py-3 text-left">Type</th>
              <th className="px-4 py-3 text-left">Status</th>
              <th className="px-4 py-3 text-left">Date</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 text-sm">
            {transactions.length === 0 ? (
              <tr>
                <td colSpan="6" className="text-center text-gray-400 py-8">
                  No transactions yet.
                </td>
              </tr>
            ) : (
              transactions.map((t) => {
                const isDebit = currentUser && t.sender?.email === currentUser.email;
                const counterparty = isDebit ? t.recipient : t.sender;
                return (
                  <tr
                    key={t.transactionId}
                    onClick={() => setSelected(t)}
                    className="hover:bg-blue-50 cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3 font-mono text-xs text-gray-500">
                      {t.transactionId}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-800">{counterparty?.name ?? "—"}</p>
                      <p className="text-xs text-gray-400 font-mono">{counterparty?.accountNumber ?? "—"}</p>
                    </td>
                    <td className="px-4 py-3 font-semibold">
                      {isDebit ? (
                        <span className="text-red-600">− ₹{t.amount}</span>
                      ) : (
                        <span className="text-green-600">+ ₹{t.amount}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                        isDebit ? "bg-red-50 text-red-600" : "bg-green-50 text-green-600"
                      }`}>
                        {isDebit ? "Debit" : "Credit"}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={t.status} />
                    </td>
                    <td className="px-4 py-3 text-gray-500">
                      {new Date(t.createdAt).toLocaleDateString("en-IN", {
                        day: "2-digit", month: "short", year: "numeric",
                      })}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {hasMore && transactions.length > 0 && (
        <div className="mt-4 text-center">
          <button
            onClick={loadMore}
            className="px-6 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition"
          >
            Load more
          </button>
        </div>
      )}

      <TransactionModal
        tx={selected}
        currentUser={currentUser}
        onClose={() => setSelected(null)}
      />
    </div>
  );
}
