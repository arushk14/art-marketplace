/** Shown when a page's data could not be loaded, so it isn't mistaken for "nothing here". */
export function LoadError({ message }: { message: string }) {
  return (
    <div className="container-content flex flex-col items-center justify-center gap-5 py-32 text-center">
      <p className="font-serif text-2xl text-ink">{message}</p>
      <button onClick={() => window.location.reload()} className="btn-outline">Try again</button>
    </div>
  );
}
