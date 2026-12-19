import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Navbar from '../../components/Navbar';
import Footer from '../../components/Footer';
import api from '../../services/Api.js';

const policyTitles = {
  terms: 'Terms & Conditions',
  privacy: 'Privacy Policy',
  refund: 'Refund Policy',
  cancellation: 'Cancellation Policy',
};

const policyLinks = Object.entries(policyTitles);

export default function Policy() {
  const { policyType } = useParams();
  const [content, setContent] = useState('');
  const [loadedPolicyType, setLoadedPolicyType] = useState(null);
  const title = policyTitles[policyType];
  const loading = loadedPolicyType !== policyType;

  useEffect(() => {
    let active = true;
    api.get(`/policies/${policyType}`)
      .then(({ data }) => {
        if (active) {
          setContent(data.policy?.content || '');
          setLoadedPolicyType(policyType);
        }
      })
      .catch(() => {
        if (active) {
          setContent('');
          setLoadedPolicyType(policyType);
        }
      });
    return () => { active = false; };
  }, [policyType]);

  if (!title) {
    return <div className="min-h-screen p-10 text-center">Policy not found.</div>;
  }

  return (
    <div className="store-page min-h-screen font-['Plus_Jakarta_Sans']">
      <Navbar />
      <main className="mx-auto max-w-6xl px-6 py-16 md:py-24">
        <div className="grid gap-8 md:grid-cols-[220px_minmax(0,1fr)] md:items-start md:gap-12">
          <aside className="rounded-2xl border border-[#e9e1d7] bg-white p-4 shadow-sm md:sticky md:top-8">
            <h2 className="px-3 pb-3 text-xs font-black uppercase tracking-[.18em] text-[#806345]">Policies</h2>
            <nav aria-label="Policy pages" className="space-y-1">
              {policyLinks.map(([key, label]) => (
                <Link
                  key={key}
                  to={`/policies/${key}`}
                  className={`block rounded-xl px-3 py-3 text-sm font-semibold transition ${
                    policyType === key
                      ? 'bg-[#806345] text-white shadow-sm'
                      : 'text-slate-600 hover:bg-[#f5efe7] hover:text-[#806345]'
                  }`}
                >
                  {label}
                </Link>
              ))}
            </nav>
          </aside>

          <section>
        <p className="text-xs font-bold uppercase tracking-[.18em] text-[#0D9488]">Israr Elixir Policies</p>
        <h1 className="mt-5 text-2xl font-black tracking-tight text-slate-900 md:text-6xl">{title}</h1>
        {loading ? (
          <p className="mt-10 text-slate-500">Loading policy…</p>
        ) : (
          <div className="mt-10 rounded-3xl border border-slate-100 bg-white p-6 text-base leading-8 text-slate-600 shadow-sm md:p-10">
            {content ? <p className="whitespace-pre-wrap">{content}</p> : <p>This policy has not been published yet.</p>}
          </div>
        )}
          </section>
        </div>
      </main>
      <Footer />
    </div>
  );
}
