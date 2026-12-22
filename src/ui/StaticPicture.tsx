import React, { useState } from 'react';
import type { StaticStill } from '../lib/staticMedia';

interface StaticPictureProps extends Omit<
  React.ImgHTMLAttributes<HTMLImageElement>,
  'src' | 'srcSet' | 'width' | 'height'
> {
  still: StaticStill | undefined;
  sizes: string;
  /** Rendered when there is no prepared variant or its file cannot be loaded. */
  fallback: React.ReactNode;
}

/** Prepared responsive image; the browser downloads one format and one width. */
export const StaticPicture: React.FC<StaticPictureProps> = ({
  still,
  sizes,
  fallback,
  onError,
  alt = '',
  ...imgProps
}) => {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!still || failedSrc === still.src) return <>{fallback}</>;
  return (
    <picture className="contents">
      <source type="image/avif" srcSet={still.avifSrcSet} sizes={sizes} />
      <source type="image/webp" srcSet={still.webpSrcSet} sizes={sizes} />
      <img
        {...imgProps}
        alt={alt}
        src={still.src}
        width={still.width}
        height={still.height}
        onError={(event) => {
          setFailedSrc(still.src);
          onError?.(event);
        }}
      />
    </picture>
  );
};
