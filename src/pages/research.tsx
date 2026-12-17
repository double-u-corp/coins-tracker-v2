import type { NextPage } from "next";
import Head from "next/head";
import ResearchView from "@/features/research/ResearchView";

const ResearchPage: NextPage = () => {
  return (
    <>
      <Head>
        <title>Coins Tracker — Research</title>
      </Head>
      <ResearchView />
    </>
  );
};

export default ResearchPage;
