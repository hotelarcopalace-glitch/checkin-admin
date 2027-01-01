import type { Metadata } from "next";
import QuoteForm from "@/components/QuoteForm";

export const metadata: Metadata = {
  title: "Get a Quotation - CHECKIN Hotel Software",
  description: "Choose the CHECKIN modules for your hotel or restaurant and download your quotation.",
};

export default function QuotePage() {
  return (
    <main className="min-h-screen bg-[#FBF4E8] px-4 py-8 text-[#2b1a14]">
      <div className="mx-auto max-w-2xl">
        <a href="/" className="text-sm font-semibold text-[#5E1B22] hover:underline">
          &larr; checkin.co.in
        </a>
        <h1 className="mt-3 font-serif text-3xl font-semibold text-[#5E1B22]">Get your quotation</h1>
        <p className="mt-2 text-[#6b5a4e]">
          Fill in your details, tick the modules you need and download your quotation as a PDF.
        </p>
        <QuoteForm />
        <p className="mt-6 text-center text-sm text-[#6b5a4e]">
          Need help? Call{" "}
          <a className="font-semibold text-[#5E1B22]" href="tel:+919351449441">
            93514-49441
          </a>
          . We use these details only to prepare your quotation and to contact you about it.
        </p>
      </div>
    </main>
  );
}
