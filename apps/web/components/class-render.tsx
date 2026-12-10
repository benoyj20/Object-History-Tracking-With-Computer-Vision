import { ClassGlyph, classColor } from "@/components/class-glyph";
import { CLASS_ICONS } from "@/lib/console-renders";
import { cn } from "@/lib/utils";

/*
 * A class's rendered model (sprites.py --icons) on a sunken tile, its class
 * colour as the tile's foot so it still reads without the picture. Classes
 * with no model fall back to the flat glyph. Decorative: the text beside it
 * always names the class.
 */
export function ClassRender({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const src = CLASS_ICONS.src[name];
  if (!src)
    return <ClassGlyph variant="pencil" name={name} className={className} />;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "class-render inline-flex size-11 shrink-0 items-center justify-center rounded-[2px] border border-b-2 border-rule-strong bg-sunken",
        className,
      )}
      style={{ borderBottomColor: classColor(name) }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a 44 px static icon; next/image adds nothing at this size */}
      <img
        src={src}
        alt=""
        width={CLASS_ICONS.px}
        height={CLASS_ICONS.px}
        loading="lazy"
        decoding="async"
        className="size-full object-contain p-0.5"
      />
    </span>
  );
}
