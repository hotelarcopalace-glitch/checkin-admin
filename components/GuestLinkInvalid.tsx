/** Shown by the /g/<code> pages when <code> is not shaped like a hotel's guest check-in code. */
export default function GuestLinkInvalid() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-6 text-center">
      <h1 className="text-xl font-semibold">This link is not valid</h1>
      <p className="mt-3 text-sm text-slate-600">
        Please scan the QR code at the hotel reception again, or ask the reception for the link.
      </p>
      <p lang="hi" className="mt-2 text-sm text-slate-600">
        यह लिंक सही नहीं है। कृपया रिसेप्शन पर लगा QR कोड दोबारा स्कैन करें।
      </p>
    </main>
  );
}
