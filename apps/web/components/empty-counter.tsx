import Image from "next/image";
import { CONSOLE_SCENES } from "@/lib/console-renders";

/*
 * The empty states' picture: the landing page's night counter with nothing on
 * it yet (journey.py --empty). Decorative; the notice beside it says what is
 * missing and what to do.
 */
export function EmptyCounter() {
  const { src, width, height } = CONSOLE_SCENES.empty;
  return (
    <figure className="console-frame overflow-hidden bg-sunken">
      <Image
        src={src}
        alt=""
        width={width}
        height={height}
        sizes="(min-width: 90rem) 86rem, 100vw"
        className="block h-auto w-full"
        priority
      />
      <figcaption className="px-4 py-2 text-xs text-graphite">
        A 3D render of an empty kitchen counter, waiting for its first session.
      </figcaption>
    </figure>
  );
}
