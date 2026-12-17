import type { NextPage } from "next";
import Head from "next/head";
import HomeTable from "@/features/home/HomeTable";

const DashboardPage: NextPage = () => {
  return (
    <>
      <Head>
        <title>Coins Tracker — Dashboard</title>
      </Head>
      <HomeTable />
    </>
  );
};

export default DashboardPage;
