import { AuthControls } from "@/components/AuthControls";
import { ListToolForm } from "@/components/ListToolForm";
import { PublicToolList } from "@/components/PublicToolList";

// The public landing page. This file is a Server Component that only lays out
// static markup; everything that depends on who is looking at it lives in the
// three client components below, each of which gets its data from Convex.
export default function Home() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-10 px-6 py-8 font-sans sm:py-12">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-xl font-semibold tracking-tight">
          Lend<span className="text-emerald-600">Loop</span>
        </h1>
        <AuthControls />
      </header>

      <main className="flex flex-col gap-10">
        <section className="space-y-3">
          <p className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            Borrow what you need. Lend what you don&apos;t.
          </p>
          <p className="text-zinc-600 dark:text-zinc-400">
            A tool-lending board for your neighborhood. See what&apos;s on
            offer below, then sign in to borrow something or list your own.
          </p>
        </section>

        <section aria-labelledby="available-tools" className="space-y-4">
          <h2 id="available-tools" className="text-lg font-semibold">
            Available tools
          </h2>
          <PublicToolList />
        </section>

        <ListToolForm />
      </main>
    </div>
  );
}
