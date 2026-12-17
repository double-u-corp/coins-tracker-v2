import type { NextPage } from "next";
import Head from "next/head";
import BitgetTickersView from "@/features/bitget/BitgetTickersView";

const BitgetPage: NextPage = () => {
  return (
    <>
      <Head>
        <title>Bitget tickers — live USDT</title>
      </Head>
      <h1 className="mb-2 text-2xl font-bold text-gray-900">Bitget prices</h1>
      <p className="mb-6 text-sm text-gray-500">
        Quick USD last prices from Bitget for your monitored list. Browser-only history — no DB writes.
      </p>
      <BitgetTickersView />
    </>
  );
};

export default BitgetPage;
