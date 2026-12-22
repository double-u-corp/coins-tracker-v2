import type { NextPage } from "next";
import Head from "next/head";
import BitgetTickersView from "@/features/bitget/BitgetTickersView";

// The "Bitget prices" heading and the Run all button now live inside BitgetTickersView
const BitgetPage: NextPage = () => {
  return (
    <>
      <Head>
        <title>Bitget tickers — live USDT</title>
      </Head>
      <BitgetTickersView />
    </>
  );
};

export default BitgetPage;
