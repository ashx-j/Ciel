import sun13Url from "../../../../assets/logo/ciel-sun-13.svg";
import sun13x2Url from "../../../../assets/logo/ciel-sun-13@2x.svg";
import sun19Url from "../../../../assets/logo/ciel-sun-19.svg";
import sun19x2Url from "../../../../assets/logo/ciel-sun-19@2x.svg";
import { cn } from "~/lib/utils";

// Each size's 2 files cover the same square, 1 cell per CSS pixel and 1 cell per screen pixel on 2x.
// The URLs are quoted because Vite inlines small SVGs as data URLs.
const sunMask = (size: number, url: string, url2x: string) =>
  ({
    maskImage: `image-set(url("${url}") 1x, url("${url2x}") 2x)`,
    maskSize: `${size}px ${size}px`,
    maskRepeat: "no-repeat",
    maskPosition: "center",
  }) as const;

const SUNS = {
  13: { className: "size-[13px]", style: sunMask(13, sun13Url, sun13x2Url) },
  19: { className: "size-[19px]", style: sunMask(19, sun19Url, sun19x2Url) },
};

/** The logo's pixel sun at `size` px, centered in the element and painted with its background color. */
export function CielSunIcon(props: {
  readonly size?: keyof typeof SUNS;
  readonly className?: string;
}) {
  const sun = SUNS[props.size ?? 13];
  return (
    <span
      aria-hidden
      className={cn("shrink-0", sun.className, props.className)}
      style={sun.style}
    />
  );
}
