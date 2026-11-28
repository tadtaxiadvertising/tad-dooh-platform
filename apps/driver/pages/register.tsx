import Head from "next/head";
import { DriverRegistrationWizard } from "../components/register/DriverRegistrationWizard";

export default function DriverRegisterPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0a0a0a] bg-[radial-gradient(ellipse_at_top,rgba(255,212,0,0.07),transparent_55%)] px-4 py-8 text-white sm:px-6 sm:py-12">
      <Head>
        <title>Registro | TAD DRIVER</title>
      </Head>
      <DriverRegistrationWizard />
    </main>
  );
}
