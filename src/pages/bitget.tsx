import type { GetServerSideProps } from "next";

/** Old /bitget URL → home (Bitget is now the landing page). */
export const getServerSideProps: GetServerSideProps = async () => {
  return {
    redirect: {
      destination: "/",
      permanent: false,
    },
  };
};

export default function BitgetRedirect() {
  return null;
}
