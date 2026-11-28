/**
 * Thumbnail — the cover of a Reel or Short, and its 16:9 YouTube variant.
 *
 * Usage: node scripts/render-thumbnail.mjs --title "<hook>" --language he|en|ar --image <still|video> --out <abs.jpg>
 *
 * The picture is the video's own (a scene still, or a frame of the reel). The hook sits on a
 * caption-style dark plate, white on dark as the brand's captions are, which also hides any
 * caption burned into the frame. On the 9:16 cover the hook and the brand mark stay inside the
 * centre 4:5 band, which the Instagram grid keeps.
 */
import React from 'react';
import {AbsoluteFill, Img, useVideoConfig} from 'remotion';
import {z} from 'zod';
import {getMark} from '../brands/marks';
import {fixHebrewPrefixHyphen} from '../lib/bidi';
import {getBrand} from '../lib/brand';
import {loadLocaleFonts} from '../lib/fonts';
import {isRtl, localeDir} from '../lib/locale';

export const thumbnailSchema = z.object({
  brandId: z.string(),
  title: z.string(),
  language: z.enum(['he', 'en', 'ar']),
  /** The background picture as a data URI (render-thumbnail.mjs fills it in) */
  image: z.string(),
});

type ThumbnailProps = z.infer<typeof thumbnailSchema>;

/** Font size that keeps a hook of this length to about four lines in the plate */
const hookSize = (chars: number, portrait: boolean): number => {
  const [large, small] = portrait ? [92, 68] : [64, 46];
  if (chars <= 30) return large;
  if (chars >= 70) return small;
  return Math.round(large - ((chars - 30) / 40) * (large - small));
};

export const Thumbnail: React.FC<ThumbnailProps> = ({brandId, title, language, image}) => {
  const brand = getBrand(brandId);
  const Mark = getMark(brandId);
  const fonts = loadLocaleFonts(brand, language);
  const {width, height} = useVideoConfig();
  const portrait = height > width;
  const rtl = isRtl(language);
  const text = language === 'he' ? fixHebrewPrefixHyphen(title) : title;
  const fontSize = hookSize(title.length, portrait);
  const pad = portrait ? 72 : 56;
  // 9:16: the 4:5 grid crop keeps rows safeTop .. height - safeTop
  const safeTop = portrait ? (height - width * 1.25) / 2 : 0;
  const markTop = safeTop + (portrait ? 40 : 36);
  // The preview card: a window onto the video's picture
  const card = portrait
    ? {top: markTop + 96, left: pad + 40, width: width - 2 * (pad + 40), height: 600}
    : {top: 48, left: rtl ? pad : width - pad - 380, width: 380, height: height - 96};

  return (
    <AbsoluteFill style={{backgroundColor: brand.colors.bg, fontFamily: fonts.display}}>
      {/* The video's picture, blurred, as the ground */}
      {image ? (
        <Img
          src={image}
          style={{position: 'absolute', inset: -60, width: width + 120, height: height + 120, objectFit: 'cover', filter: 'blur(28px) saturate(1.2)'}}
        />
      ) : null}
      <AbsoluteFill style={{backgroundColor: `${brand.colors.bg}99`}} />

      {/* Brand mark */}
      <div
        style={{
          position: 'absolute',
          top: markTop,
          left: pad,
          right: pad,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          direction: 'ltr',
          justifyContent: portrait ? 'center' : rtl ? 'flex-end' : 'flex-start',
        }}
      >
        <Mark size={portrait ? 52 : 40} color={brand.colors.profit} />
        <span style={{fontFamily: fonts.body, fontSize: portrait ? 38 : 30, fontWeight: 700, color: brand.colors.ink}}>
          {brand.name}
        </span>
      </div>

      {/* The preview card */}
      {image ? (
        <div
          style={{
            position: 'absolute',
            ...card,
            borderRadius: 28,
            overflow: 'hidden',
            border: `3px solid ${brand.colors.line}`,
            boxShadow: '0 24px 60px rgba(0,0,0,0.55)',
          }}
        >
          <Img src={image} style={{width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 35%'}} />
        </div>
      ) : null}

      {/* The hook, as a caption plate */}
      <div
        style={{
          position: 'absolute',
          left: portrait ? pad : rtl ? card.left + card.width + 40 : pad,
          right: portrait ? pad : rtl ? pad : width - card.left + 40,
          top: portrait ? card.top + card.height + 40 : undefined,
          bottom: portrait ? safeTop + 40 : undefined,
          height: portrait ? undefined : height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: rtl ? 'flex-end' : 'flex-start',
        }}
      >
        <div
          style={{
            direction: localeDir(language),
            textAlign: rtl ? 'right' : 'left',
            backgroundColor: `${brand.colors.bg}eb`,
            borderRadius: 24,
            padding: portrait ? '36px 44px' : '28px 32px',
            borderInlineStart: `10px solid ${brand.colors.brand}`,
            boxShadow: '0 12px 40px rgba(0,0,0,0.45)',
          }}
        >
          <span style={{fontSize, fontWeight: 800, color: brand.colors.ink, lineHeight: 1.18, letterSpacing: rtl ? 'normal' : '-0.02em'}}>
            {text}
          </span>
        </div>
      </div>
    </AbsoluteFill>
  );
};
