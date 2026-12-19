import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckmarkBadge01Icon, Delete02Icon, Message01Icon, StarIcon } from "hugeicons-react";
import { toast } from "react-toastify";
import ReviewService from "../services/ReviewService.js";

const emptyForm = { rating: 0, title: "", comment: "" };

const Stars = ({ value = 0, onChange, size = 18 }) => (
  <div className="flex items-center gap-1" aria-label={`${value} out of 5 stars`}>
    {[1, 2, 3, 4, 5].map((star) => (
      <button key={star} type="button" disabled={!onChange} onClick={() => onChange?.(star)} aria-label={`${star} star${star > 1 ? "s" : ""}`}>
        <StarIcon size={size} variant="bulk" className={star <= value ? "text-amber-400" : "text-slate-200"} />
      </button>
    ))}
  </div>
);

const ReviewForm = ({ initial = emptyForm, onSubmit, loading, onCancel }) => {
  const [form, setForm] = useState(initial);
  const [images, setImages] = useState([]);
  const submit = async (event) => {
    event.preventDefault();
    if (!form.rating || form.comment.trim().length < 5) return toast.error("Choose a rating and write at least 5 characters");
    await onSubmit({ ...form, images });
    if (!onCancel) setForm(emptyForm);
  };
  return (
    <form onSubmit={submit} className="rounded-2xl border border-[#e9e1d7] bg-[#fffdfa] p-5">
      <div className="mb-4 flex items-center justify-between gap-4">
        <label className="text-[10px] font-black uppercase tracking-[.16em] text-[#806345]">Your rating</label>
        <Stars value={form.rating} onChange={(rating) => setForm((current) => ({ ...current, rating }))} />
      </div>
      <input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} maxLength={120} placeholder="Review title (optional)" className="mb-3 w-full border border-[#e9e1d7] bg-white p-3 text-sm outline-none" />
      <textarea value={form.comment} onChange={(event) => setForm({ ...form, comment: event.target.value })} maxLength={2000} required rows={4} placeholder="Tell other customers about your experience" className="w-full resize-y border border-[#e9e1d7] bg-white p-3 text-sm outline-none" />
      <input type="file" accept="image/*" multiple onChange={(event) => setImages(Array.from(event.target.files || []).slice(0, 4))} className="mt-3 block w-full text-xs text-slate-500" />
      <div className="mt-4 flex flex-wrap gap-3">
        <button disabled={loading} className="rounded-xl bg-[#302a23] px-5 py-3 text-[10px] font-black uppercase tracking-widest text-white disabled:opacity-50">{loading ? "Saving..." : onCancel ? "Save changes" : "Submit review"}</button>
        {onCancel && <button type="button" onClick={onCancel} className="rounded-xl bg-[#f1e9df] px-5 py-3 text-[10px] font-black uppercase tracking-widest text-[#806345]">Cancel</button>}
      </div>
    </form>
  );
};

const ReviewSection = ({ productId, user, navigate, onSummary }) => {
  const [data, setData] = useState({ reviews: [], summary: { averageRating: 0, totalReviews: 0, distribution: {} }, pagination: {} });
  const [sort, setSort] = useState("recent");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null);
  const [formOpen, setFormOpen] = useState(false);

  const load = useCallback(async (nextPage = 1, nextSort = "recent") => {
    setLoading(true);
    try { setData(await ReviewService.list(productId, { page: nextPage, sort: nextSort })); }
    catch (error) { toast.error(error.response?.data?.message || "Failed to load reviews"); }
    finally { setLoading(false); }
  }, [productId]);
  useEffect(() => { load(1, sort); }, [load, sort]);
  useEffect(() => { onSummary?.(data.summary); }, [data.summary, onSummary]);

  const submit = async (form) => {
    setSaving(true);
    try {
      const response = editing ? await ReviewService.update(editing._id, form) : await ReviewService.create(productId, form);
      toast.success(response.message);
      setEditing(null); setFormOpen(false); await load(page, sort);
    } catch (error) { toast.error(error.response?.data?.message || "Could not save review"); }
    finally { setSaving(false); }
  };
  const remove = async (reviewId) => {
    if (!window.confirm("Delete your review?")) return;
      try { await ReviewService.remove(reviewId); toast.success("Review deleted"); await load(page, sort); }
    catch (error) { toast.error(error.response?.data?.message || "Could not delete review"); }
  };
  const summary = data.summary || {};
  const distribution = summary.distribution || {};
  const hasOwnReview = useMemo(() => data.reviews.some((review) => String(review.user?._id || review.user) === String(user?._id)), [data.reviews, user]);

  return (
    <section className="py-10 md:py-20">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-[#e9e1d7] pb-6">
        <div><p className="mb-2 text-[10px] font-black uppercase tracking-[.2em] text-[#806345]">Customer feedback</p><h2 className="text-3xl font-black tracking-tight text-slate-900">Reviews</h2></div>
        <div className="flex items-center gap-2 text-sm font-black text-slate-900"><StarIcon size={18} className="text-amber-400" variant="bulk" /> {summary.averageRating || "—"} <span className="font-bold text-slate-400">({summary.totalReviews || 0})</span></div>
      </div>
      <div className="mb-8 grid gap-6 rounded-2xl border border-[#e9e1d7] bg-white/60 p-5 md:grid-cols-[minmax(180px,.7fr)_1fr]">
        <div className="text-center"><p className="text-5xl font-black text-[#302a23]">{summary.averageRating || "—"}</p><Stars value={Math.round(summary.averageRating || 0)} size={16} /><p className="mt-2 text-xs font-bold text-slate-400">{summary.totalReviews || 0} total reviews</p></div>
        <div className="space-y-2">{[5, 4, 3, 2, 1].map((rating) => <div key={rating} className="flex items-center gap-3 text-xs font-bold text-slate-500"><span className="w-8">{rating} ★</span><div className="h-2 flex-1 rounded-full bg-[#eee5da]"><div className="h-full rounded-full bg-amber-400" style={{ width: `${summary.totalReviews ? ((distribution[rating] || 0) / summary.totalReviews) * 100 : 0}%` }} /></div><span className="w-6 text-right">{distribution[rating] || 0}</span></div>)}</div>
      </div>
      {user?.role === "user" && !hasOwnReview && !formOpen && <button onClick={() => setFormOpen(true)} className="mb-8 rounded-xl bg-[#302a23] px-5 py-3 text-[10px] font-black uppercase tracking-widest text-white">Write a review</button>}
      {!user && <button onClick={() => navigate?.("/login")} className="mb-8 rounded-xl bg-[#f1e9df] px-5 py-3 text-[10px] font-black uppercase tracking-widest text-[#806345]">Sign in to review</button>}
      {formOpen && <div className="mb-8"><ReviewForm onSubmit={submit} loading={saving} onCancel={() => setFormOpen(false)} /></div>}
      <div className="mb-6 flex justify-end"><select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }} className="border border-[#e9e1d7] bg-white p-3 text-xs font-bold"><option value="recent">Most recent</option><option value="highest">Highest rated</option><option value="lowest">Lowest rated</option></select></div>
      {loading ? <p className="py-10 text-center text-sm font-bold text-slate-400">Loading reviews...</p> : data.reviews.length === 0 ? <div className="rounded-2xl border border-dashed border-[#d8cbbb] py-14 text-center"><Message01Icon size={42} className="mx-auto mb-4 text-[#d8cbbb]" /><h3 className="text-xl font-black text-slate-900">No reviews yet</h3><p className="mt-2 text-sm font-bold text-slate-400">Be the first to share your experience.</p></div> : <div className="space-y-4">{data.reviews.map((review) => { const own = String(review.user?._id || review.user) === String(user?._id); return <article key={review._id} className="rounded-2xl border border-[#e9e1d7] bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-black text-slate-900">{review.user?.name || "Customer"}</p><div className="mt-1 flex items-center gap-3"><Stars value={review.rating} size={15} /><span className="text-xs text-slate-400">{new Date(review.createdAt).toLocaleDateString()}</span>{review.verifiedPurchase && <span className="flex items-center gap-1 text-[10px] font-black uppercase text-[#7d8a61]"><CheckmarkBadge01Icon size={14} /> Verified purchase</span>}</div></div>{own && <div className="flex gap-2"><button onClick={() => setEditing(review)} className="text-xs font-bold text-[#806345]">Edit</button><button onClick={() => remove(review._id)} aria-label="Delete review"><Delete02Icon size={16} className="text-rose-500" /></button></div>}</div>{editing?._id === review._id && <div className="mt-4"><ReviewForm initial={{ rating: review.rating, title: review.title || "", comment: review.comment }} onSubmit={submit} loading={saving} onCancel={() => setEditing(null)} /></div>}{editing?._id !== review._id && <><h3 className="mt-4 font-black text-slate-900">{review.title || "Customer review"}</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-slate-600">{review.comment}</p></>}</article>; })}</div>}
      {(data.pagination?.totalPages || 0) > 1 && <div className="mt-8 flex items-center justify-center gap-4"><button disabled={page <= 1} onClick={() => { setPage(page - 1); load(page - 1, sort); }} className="rounded-lg border px-4 py-2 text-xs disabled:opacity-40">Previous</button><span className="text-xs font-bold text-slate-500">Page {page} of {data.pagination.totalPages}</span><button disabled={page >= data.pagination.totalPages} onClick={() => { setPage(page + 1); load(page + 1, sort); }} className="rounded-lg border px-4 py-2 text-xs disabled:opacity-40">Next</button></div>}
    </section>
  );
};

export default ReviewSection;
