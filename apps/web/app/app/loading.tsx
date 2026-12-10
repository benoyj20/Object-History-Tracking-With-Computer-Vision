/**
 * Shown while the page asks the history service; shaped like the console
 * (session line, then the photo and its transport beside the side panel).
 * Still blocks, not a pulse: nothing in the app loops.
 */
export default function Loading() {
  const block = "rounded-[3px] bg-sunken";
  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className="mx-auto flex w-full max-w-[90rem] flex-col gap-4 px-4 pt-4 pb-8 sm:px-6 lg:h-[calc(100dvh-4rem)] lg:gap-3 lg:px-10 lg:pb-4"
    >
      <p className="sr-only">Loading the history…</p>
      <div className={`h-11 w-2/3 max-w-xl ${block}`} />
      <div className="grid gap-6 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)] xl:grid-cols-[minmax(0,1fr)_28rem]">
        <div className="flex flex-col gap-3 lg:min-h-0">
          <div className={`h-10 w-1/2 ${block}`} />
          <div
            className={`aspect-[4/3] w-full lg:aspect-auto lg:flex-1 ${block}`}
          />
          <div className={`h-24 ${block}`} />
        </div>
        <div className={`h-96 lg:h-full ${block}`} />
      </div>
    </div>
  );
}
