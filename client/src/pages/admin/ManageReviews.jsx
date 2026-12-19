import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { FiLoader, FiTrash2 } from "react-icons/fi";
import { deleteReview, getReviews } from "../../services/AdminService.js";

const ManageReviews = () => {
  const [reviews, setReviews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1 });
  const load = async (page = 1) => {
    setLoading(true);
    try { const response = await getReviews({ page, limit: 20 }); setReviews(response.data.reviews || []); setPagination(response.data.pagination || { page, totalPages: 1 }); }
    catch (error) { toast.error(error.response?.data?.message || "Failed to load reviews"); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  const remove = async (id) => {
    if (!window.confirm("Remove this review?")) return;
    try { await deleteReview(id); toast.success("Review removed"); load(pagination.page); }
    catch (error) { toast.error(error.response?.data?.message || "Could not remove review"); }
  };
  return <div className="space-y-6">
    <div><h1 className="text-2xl font-black">Product Reviews</h1><p className="mt-1 text-sm text-gray-500">Moderate customer feedback across the store.</p></div>
    <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
      {loading ? <div className="flex justify-center p-12"><FiLoader className="animate-spin" /></div> : reviews.length === 0 ? <p className="p-12 text-center text-gray-500">No reviews found.</p> : <div className="divide-y divide-gray-100">{reviews.map((review) => <div key={review._id} className="flex flex-col gap-4 p-5 md:flex-row md:items-start md:justify-between"><div><div className="flex flex-wrap items-center gap-3"><h2 className="font-bold">{review.product?.name || "Deleted product"}</h2><span className="text-amber-500">{"★".repeat(review.rating)}{"☆".repeat(5 - review.rating)}</span>{review.verifiedPurchase && <span className="text-xs font-bold text-green-700">Verified purchase</span>}</div><p className="mt-1 text-sm text-gray-500">By {review.user?.name || "Unknown customer"} · {new Date(review.createdAt).toLocaleDateString()}</p>{review.title && <h3 className="mt-3 font-bold">{review.title}</h3>}<p className="mt-1 max-w-3xl whitespace-pre-wrap text-sm text-gray-700">{review.comment}</p></div><button onClick={() => remove(review._id)} className="inline-flex items-center gap-2 self-start rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-600 hover:bg-rose-100"><FiTrash2 /> Remove</button></div>)}</div>}
    </div>
    {pagination.totalPages > 1 && <div className="flex items-center justify-center gap-4"><button disabled={pagination.page <= 1} onClick={() => load(pagination.page - 1)} className="rounded-lg border px-4 py-2 text-xs disabled:opacity-40">Previous</button><span className="text-xs text-gray-500">Page {pagination.page} of {pagination.totalPages}</span><button disabled={pagination.page >= pagination.totalPages} onClick={() => load(pagination.page + 1)} className="rounded-lg border px-4 py-2 text-xs disabled:opacity-40">Next</button></div>}
  </div>;
};

export default ManageReviews;
