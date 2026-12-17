import type { NextPage } from "next";
import Head from "next/head";
import HomeMonitorBoard from "@/features/home/HomeMonitorBoard";
import { useHomeLogic } from "@/features/home/useHomeLogic";

const MonitorPage: NextPage = () => {
  const { allCoins, loading, error } = useHomeLogic();
  const universe = (allCoins || []).filter(
    (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
  );

  return (
    <>
      <Head>
        <title>Coins Tracker — Monitor</title>
      </Head>
      <div className="mx-auto max-w-6xl space-y-4">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">Monitor</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            All tracked coins · 30d support labels from scan · entry research prompt follows filter.
          </p>
        </div>
        {error && (
          <p className="text-sm text-rose-600">{error}</p>
        )}
        {loading && !universe.length ? (
          <p className="text-sm text-slate-500">Loading coins…</p>
        ) : (
          <HomeMonitorBoard universe={universe} />
        )}
      </div>
    </>
  );
};

export default MonitorPage;
