import logoUrl from "../../../../assets/logo/ciel-logo.png";
import logo16Url from "../../../../assets/logo/ciel-logo-16.png";
import logo20Url from "../../../../assets/logo/ciel-logo-20.png";
import logo24Url from "../../../../assets/logo/ciel-logo-24.png";
import logo30Url from "../../../../assets/logo/ciel-logo-30.png";
import logo32Url from "../../../../assets/logo/ciel-logo-32.png";
import logo36Url from "../../../../assets/logo/ciel-logo-36.png";
import logo40Url from "../../../../assets/logo/ciel-logo-40.png";
import logo48Url from "../../../../assets/logo/ciel-logo-48.png";
import logo60Url from "../../../../assets/logo/ciel-logo-60.png";

// The small logo files, each drawn for its own size. docs/brand.md says why they are not scaled.
const SMALL_LOGO_URLS = {
  16: logo16Url,
  20: logo20Url,
  24: logo24Url,
  30: logo30Url,
  32: logo32Url,
  36: logo36Url,
  40: logo40Url,
  48: logo48Url,
  60: logo60Url,
};

type SmallLogoSize = keyof typeof SMALL_LOGO_URLS;

const isSmallLogoSize = (size: number): size is SmallLogoSize => size in SMALL_LOGO_URLS;

/**
 * Ciel's logo at `size` CSS pixels, from the small file of that size. A 2x screen gets the small
 * file of double the size, or the big logo when the double is 64 px or more and has no small file.
 */
export function T3AppIcon(props: { readonly size: SmallLogoSize; readonly className?: string }) {
  const double = props.size * 2;
  return (
    <img
      src={SMALL_LOGO_URLS[props.size]}
      srcSet={`${isSmallLogoSize(double) ? SMALL_LOGO_URLS[double] : logoUrl} 2x`}
      width={props.size}
      height={props.size}
      alt=""
      className={props.className}
    />
  );
}
