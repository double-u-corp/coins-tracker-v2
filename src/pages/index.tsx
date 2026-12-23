import type { NextPage } from "next";
import Head from "next/head";
import BitgetTickersView from "@/features/bitget/BitgetTickersView";

const HomePage: NextPage = () => {
  return (
    <>
      <Head>
        <title>Coins Tracker — Bitget</title>
      </Head>
      <BitgetTickersView />
    </>
  );
};

export default HomePage;
