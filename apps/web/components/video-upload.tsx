"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AttentionMark, CheckMark } from "@/components/marks";
import { JobPicture, SetupClip } from "@/components/upload-renders";
import { selectionHref } from "@/lib/params";
import { problemSchema, videoJobSchema, type VideoJob } from "@/lib/schemas";
import {
  checkSessionName,
  MAX_SESSION_NAME_CHARACTERS,
} from "@/lib/session-name";
import { cn } from "@/lib/utils";
import {
  localInputToIso,
  POLL_INTERVAL_MS,
  startTimeNote,
  jobProgress,
  uploadSteps,
  VIDEO_PANEL_ID,
  videoMediaType,
  type UploadStep,
} from "@/lib/video-upload";

/*
 * "Add a video": upload a phone video and follow it becoming a session. The
 * browser sends the file to /api/video-upload (XMLHttpRequest, for upload
 * progress), then asks /api/videos/<job> how it is going until the service
 * says done or failed. The service does the work: still frames every half second,
 * the detector, and the history.
 *
 * The form asks for a file and an optional session name. It asks when
 * recording started only after the service says the video does not record it
 * (`failure_reason` `start_time_missing`): every photo's time counts from that
 * moment, so the page never guesses it (not the upload time, not the file's
 * date) and the person sends the same video again with the time they enter.
 */

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; sent: number; total: number }
  | { kind: "processing"; job: VideoJob }
  | { kind: "done"; job: VideoJob }
  | { kind: "failed"; job: VideoJob | null; message: string };

/** Polls in a row that may fail (service restarting) before the panel says so. */
const MAX_POLL_FAILURES = 5;

function problemDetail(body: unknown, fallback: string): string {
  const problem = problemSchema.safeParse(body);
  return problem.success ? problem.data.detail : fallback;
}

export function VideoUpload({
  defaultOpen = false,
  variant = "panel",
}: {
  defaultOpen?: boolean;
  /**
   * "panel" is a section that opens in place; "dialog" is a button that opens
   * the same form in a modal dialog, for the console's session bar, so the
   * form never takes room from the photo. A job keeps going (and the button
   * says so) while the dialog is closed.
   */
  variant?: "panel" | "dialog";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(defaultOpen);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [fileError, setFileError] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [startInput, setStartInput] = useState("");
  /** The video has no start time of its own: show the field to enter it. */
  const [askStart, setAskStart] = useState(false);
  const startRef = useRef<HTMLInputElement>(null);
  const [pollFailures, setPollFailures] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<XMLHttpRequest | null>(null);
  const ids = useId();
  const busy = phase.kind === "uploading" || phase.kind === "processing";
  const jobId = phase.kind === "processing" ? phase.job.job_id : null;

  // A link to the panel opens it, so "Add a video" on the landing page lands
  // on the form rather than a closed heading.
  useEffect(() => {
    const target = `#${VIDEO_PANEL_ID}`;
    const onHash = () => {
      if (window.location.hash === target) setOpen(true);
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the hash exists only in the browser, after mount; the server renders the panel closed
    if (window.location.hash === target) setOpen(true);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // The dialog follows `open`: shown modally (focus moves in, Escape closes
  // it, the page behind is inert) and closed again.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Ask how the job is going until it ends. Each poll waits for the last, and
  // a job that changed (or a closed panel) stops the loop.
  useEffect(() => {
    if (jobId === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`/api/videos/${jobId}`, {
          cache: "no-store",
        });
        const body: unknown = await response.json();
        if (stopped) return;
        if (!response.ok) {
          setPhase({
            kind: "failed",
            job: null,
            message: problemDetail(
              body,
              "The service lost track of the video.",
            ),
          });
          return;
        }
        const job = videoJobSchema.parse(body);
        setPollFailures(0);
        if (job.stage === "done") {
          setPhase({ kind: "done", job });
          // The session list and tabs come from the server: fetch them again.
          router.refresh();
          return;
        }
        if (job.stage === "failed") {
          if (job.failure_reason === "start_time_missing") setAskStart(true);
          setPhase({
            kind: "failed",
            job,
            message: job.error ?? "The video could not be added.",
          });
          return;
        }
        setPhase({ kind: "processing", job });
      } catch {
        if (stopped) return;
        setPollFailures((count) => count + 1);
      }
      timer = setTimeout(poll, POLL_INTERVAL_MS);
    };
    timer = setTimeout(poll, POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId, router]);

  // When the start time is asked for, put the cursor in its field.
  useEffect(() => {
    if (askStart) startRef.current?.focus();
  }, [askStart]);

  // Stop an upload still running when the panel goes away.
  useEffect(() => () => requestRef.current?.abort(), []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setFileError("Pick a video first.");
      return;
    }
    const checked = videoMediaType(file);
    if (!checked.ok) {
      setFileError(checked.message);
      return;
    }
    const name = checkSessionName(nameInput);
    if (!name.ok) {
      setFileError(name.message);
      return;
    }
    const startedAt = askStart ? localInputToIso(startInput) : null;
    if (askStart && startedAt === null) {
      setFileError("Enter when recording started, as a date and a time.");
      startRef.current?.focus();
      return;
    }
    setFileError(null);
    setPollFailures(0);
    const search = new URLSearchParams({ filename: file.name.slice(0, 200) });
    if (name.name) search.set("name", name.name);
    if (startedAt) search.set("started_at", startedAt);
    const request = new XMLHttpRequest();
    requestRef.current = request;
    request.open("POST", `/api/video-upload?${search}`);
    request.setRequestHeader("content-type", checked.type);
    request.responseType = "json";
    request.upload.onprogress = (progress) => {
      setPhase({
        kind: "uploading",
        sent: progress.loaded,
        total: progress.lengthComputable ? progress.total : file.size,
      });
    };
    request.onload = () => {
      requestRef.current = null;
      const body: unknown = request.response;
      if (request.status === 202) {
        const job = videoJobSchema.safeParse(body);
        if (job.success) {
          setPhase({ kind: "processing", job: job.data });
          return;
        }
      }
      setPhase({
        kind: "failed",
        job: null,
        message: problemDetail(
          body,
          `The upload was refused (HTTP ${request.status}).`,
        ),
      });
    };
    request.onerror = () => {
      requestRef.current = null;
      setPhase({
        kind: "failed",
        job: null,
        message:
          "The upload did not reach the page's server. Check that it and the history service are running, then try again.",
      });
    };
    request.onabort = () => {
      requestRef.current = null;
      setPhase({ kind: "idle" });
    };
    setPhase({ kind: "uploading", sent: 0, total: file.size });
    request.send(file);
  }

  const job =
    phase.kind === "processing" || phase.kind === "done"
      ? phase.job
      : phase.kind === "failed"
        ? phase.job
        : null;
  const steps = uploadSteps(
    job,
    phase.kind === "uploading"
      ? { sent: phase.sent, total: phase.total }
      : null,
  );
  const showSteps = phase.kind !== "idle";
  const progress = jobProgress(
    job,
    phase.kind === "uploading"
      ? { sent: phase.sent, total: phase.total }
      : null,
  );
  const note = job ? startTimeNote(job) : null;
  // Announced once per step, not on every progress tick.
  const active = steps.find((step) => step.state === "active");
  // Nothing while no upload runs: the first step only reads as active then.
  const liveText =
    phase.kind === "idle"
      ? ""
      : phase.kind === "done"
        ? "The video was added as a new session."
        : phase.kind === "failed"
          ? ""
          : active
            ? `${active.label}…`
            : "";

  const panelBody = (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <p className="max-w-[60ch] text-sm text-graphite">
          Prop the phone up so it stays still, then record while you put things
          down, move them and take them away. Pause about two seconds after each
          change: the console looks at the video every half second and keeps
          only the moments when nothing is moving, so hands are out of the way.
        </p>
        <p className="max-w-[60ch] text-sm text-graphite">
          The video goes only to the history service, which makes the photos,
          finds the objects and adds a new session to the session menu. The
          assistant reads the counts it records, never the video or photos.
        </p>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`${ids}-file`}
              className="text-sm font-medium text-ink"
            >
              Video
            </label>
            <input
              ref={fileRef}
              id={`${ids}-file`}
              name="video"
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov"
              disabled={busy}
              aria-describedby={`${ids}-file-hint`}
              aria-invalid={fileError !== null}
              onChange={() => {
                // A start time belongs to one video: a new file starts over.
                setFileError(null);
                setAskStart(false);
                setStartInput("");
              }}
              className="min-h-11 w-full rounded-[3px] border border-rule-strong bg-surface px-2 py-2 text-sm text-ink file:mr-3 file:min-h-8 file:rounded-[3px] file:border-0 file:bg-sunken file:px-3 file:font-medium file:text-ink"
            />
            <p id={`${ids}-file-hint`} className="text-xs text-graphite">
              MP4 or MOV from the phone&apos;s camera, up to 4 GB and an hour
              long.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`${ids}-name`}
              className="text-sm font-medium text-ink"
            >
              Session name{" "}
              <span className="font-normal text-graphite">(optional)</span>
            </label>
            <input
              id={`${ids}-name`}
              name="name"
              type="text"
              value={nameInput}
              disabled={busy}
              placeholder="Breakfast clean-up"
              autoComplete="off"
              onChange={(event) => setNameInput(event.target.value)}
              aria-describedby={`${ids}-name-hint`}
              className="min-h-11 w-full max-w-[24rem] rounded-[3px] border border-rule-strong bg-surface px-3 text-base text-ink"
            />
            <p id={`${ids}-name-hint`} className="text-xs text-graphite">
              Shown in the session list with the recording time beside it. Up to{" "}
              {MAX_SESSION_NAME_CHARACTERS} characters; you can rename it later.
            </p>
          </div>
          {askStart ? (
            <div className="flex flex-col gap-1.5 rounded-[3px] border border-rule-strong bg-sunken/60 p-3">
              <label
                htmlFor={`${ids}-start`}
                className="text-sm font-medium text-ink"
              >
                When did recording start?
              </label>
              <p id={`${ids}-start-hint`} className="text-xs text-graphite">
                This video does not say when it was recorded, and every
                photo&apos;s time counts from that moment, so the console will
                not guess. Enter the date and time you pressed record (the
                phone&apos;s photo library shows it in the video&apos;s
                details), then add the same video again.
              </p>
              <input
                ref={startRef}
                id={`${ids}-start`}
                name="started_at"
                type="datetime-local"
                step={1}
                required
                value={startInput}
                disabled={busy}
                onChange={(event) => setStartInput(event.target.value)}
                aria-describedby={`${ids}-start-hint`}
                className="min-h-11 w-full max-w-[16rem] rounded-[3px] border border-rule-strong bg-surface px-3 text-base text-ink"
              />
            </div>
          ) : null}
          {fileError ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {fileError}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-11 items-center gap-2 rounded-[3px] bg-ink px-5 font-medium text-stone disabled:cursor-not-allowed disabled:opacity-50"
            >
              {askStart ? "Add with this start time" : "Upload and add"}
            </button>
            {phase.kind === "uploading" ? (
              <button
                type="button"
                onClick={() => requestRef.current?.abort()}
                className="min-h-11 rounded-[3px] border border-rule px-4 text-sm font-medium text-ink hover:border-rule-strong"
              >
                Cancel upload
              </button>
            ) : null}
          </div>
        </form>
      </div>

      <p className="sr-only" aria-live="polite">
        {liveText}
      </p>
      {open && !showSteps ? <SetupClip /> : null}
      {showSteps ? (
        <div className="flex flex-col gap-3">
          <JobPicture progress={progress} failed={phase.kind === "failed"} />
          <ol className="flex flex-col border-t border-rule-strong">
            {steps.map((step) => (
              <StepRow key={step.key} step={step} />
            ))}
          </ol>
          {pollFailures >= MAX_POLL_FAILURES && phase.kind === "processing" ? (
            <p className="text-sm text-graphite">
              The service is not answering; the video may still be processing.
              This panel keeps asking.
            </p>
          ) : null}
          {note ? <p className="text-xs text-graphite">{note}</p> : null}
          {phase.kind === "failed" ? (
            <p role="alert" className="flex items-start gap-2 text-sm text-ink">
              <AttentionMark className="mt-0.5 size-4 shrink-0 text-danger" />
              <span>{phase.message}</span>
            </p>
          ) : null}
          {phase.kind === "done" && phase.job.session_id ? (
            <div className="flex flex-col gap-2">
              <p className="flex items-start gap-2 text-sm text-ink">
                <CheckMark className="mt-0.5 size-4 shrink-0" />
                <span>
                  Added as a new session
                  {phase.job.name && !phase.job.name_error ? (
                    <>, &ldquo;{phase.job.name}&rdquo;,</>
                  ) : null}{" "}
                  with {phase.job.frame_count} photos.
                </span>
              </p>
              {phase.job.name_error ? (
                <p className="flex items-start gap-2 text-sm text-ink">
                  <AttentionMark className="mt-0.5 size-4 shrink-0 text-danger" />
                  <span>{phase.job.name_error}</span>
                </p>
              ) : null}
              <Link
                href={selectionHref({ session: phase.job.session_id })}
                className="inline-flex min-h-11 w-fit items-center rounded-[3px] bg-ink px-5 font-medium text-stone"
              >
                Open the new session
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (variant === "dialog") {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          className="inline-flex min-h-11 items-center gap-2 rounded-[3px] border border-rule-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-sunken"
        >
          <span aria-hidden="true">＋</span>
          Add a video
          {busy ? (
            <span className="text-xs font-normal text-graphite">working…</span>
          ) : phase.kind === "done" ? (
            <span className="text-xs font-normal text-graphite">done</span>
          ) : null}
        </button>
        <dialog
          ref={dialogRef}
          id={VIDEO_PANEL_ID}
          aria-labelledby={`${ids}-heading`}
          className="video-dialog console-frame bg-surface text-ink"
          onClose={() => setOpen(false)}
          // A click on the backdrop (the dialog itself, outside its content)
          // or on a link inside (Open the new session) closes it.
          onClick={(event) => {
            const target = event.target;
            if (
              target === event.currentTarget ||
              (target instanceof Element && target.closest("a"))
            )
              setOpen(false);
          }}
        >
          <div className="flex items-center justify-between gap-4 border-b border-rule px-4 py-2 sm:px-5">
            {/* The subtitle sits beside the heading, not in it, so the
                dialog is named "Add a video" rather than both run together. */}
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h2
                id={`${ids}-heading`}
                className="text-base font-semibold text-ink"
              >
                Add a video
              </h2>
              <p className="text-sm text-graphite">
                Turn a phone video into a session
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[3px] text-lg text-graphite hover:bg-sunken hover:text-ink"
            >
              <span aria-hidden="true">✕</span>
              <span className="sr-only">Close</span>
            </button>
          </div>
          <div className="px-4 pt-4 pb-5 sm:px-5">{panelBody}</div>
        </dialog>
      </>
    );
  }

  return (
    <section
      id={VIDEO_PANEL_ID}
      aria-labelledby={`${ids}-heading`}
      className="console-frame scroll-mt-20 bg-surface/80"
    >
      <h2 id={`${ids}-heading`} className="text-base font-semibold text-ink">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${ids}-panel`}
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-12 w-full items-center justify-between gap-3 px-4 text-left sm:px-5"
        >
          <span>Add a video</span>
          <span className="text-sm font-normal text-graphite">
            {busy
              ? "Working…"
              : open
                ? "Hide"
                : "Turn a phone video into a session"}
          </span>
        </button>
      </h2>
      <div
        id={`${ids}-panel`}
        hidden={!open}
        className="border-t border-rule px-4 pt-4 pb-5 sm:px-5"
      >
        {panelBody}
      </div>
    </section>
  );
}

function StepRow({ step }: { step: UploadStep }) {
  return (
    <li className="flex min-h-12 items-start gap-3 border-b border-rule py-2.5">
      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
        <StepMark state={step.state} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span
          className={cn(
            "text-sm",
            step.state === "pending" ? "text-graphite" : "font-medium text-ink",
          )}
        >
          {step.label}
        </span>
        {step.detail ? (
          <span className="text-xs text-graphite tabular">{step.detail}</span>
        ) : null}
      </span>
      <span className="sr-only">
        {
          {
            done: "done",
            active: "in progress",
            pending: "not started",
            failed: "failed",
          }[step.state]
        }
      </span>
    </li>
  );
}

function StepMark({ state }: { state: UploadStep["state"] }) {
  switch (state) {
    case "done":
      return <CheckMark className="size-4 text-ink" />;
    case "failed":
      return <AttentionMark className="size-4 text-danger" />;
    case "active":
      return (
        <span
          aria-hidden="true"
          className="inline-block size-4 animate-spin rounded-full border-2 border-ink border-r-transparent motion-reduce:animate-none"
        />
      );
    case "pending":
      return (
        <span
          aria-hidden="true"
          className="inline-block size-3 rounded-full border-[1.5px] border-graphite"
        />
      );
  }
}
