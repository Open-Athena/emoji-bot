---
name: slack-emoji
description: Prepare a logo or image as a compact transparent Slack emoji, checking contrast on light and dark backgrounds.
---

# Prepare a Slack Emoji

This is a portable edition of Ryan's `/slack-emoji` workflow. Inspect the input before editing. Produce a square PNG with transparent space outside the artwork, targeting 128 or 256 pixels and keeping the file below 128 KB. These dimensions are workflow targets, not a claim about Slack's maximum accepted resolution.

1. Check the source image's license and intended audience. A public logo does not automatically grant redistribution rights; coworker portraits require consent before public sharing.
2. Inspect the source SVG or PNG. Determine whether it is an open shape, an enclosing shape with interior cutouts, or a cluster with gaps.
3. Render SVGs at high resolution before downsampling. Use project-local `tmp/` for intermediate files.
4. Preserve transparency outside the artwork. If interior cutouts disappear on dark backgrounds, add a white backing only inside the enclosing shape, never a rectangular background around the whole image.
5. Trim, pad to square, resize, and explicitly retain RGBA output. For a simple already-transparent PNG:

```bash
magick input.png -trim +repage -background none -gravity center \
  -extent '%[fx:max(w,h)]x%[fx:max(w,h)]' -resize 256x256 \
  -colorspace sRGB -type TrueColorAlpha PNG32:output-slack.png
```

6. Preview on both white and dark gray. Sample corner alpha and an interior cutout. Check file size; shrink or simplify if needed. Do not globally remove white when it is part of the artwork.
7. Return the output path, dimensions, and size. Do not upload, replace, or delete workspace emoji without explicit authorization. Prefer an unambiguous first-name alias for avatar emoji; preserve existing names and handle standard-emoji collisions explicitly.

For complex raster logos, reconstruct clean solid colors and masks instead of retaining antialiased background halos. For enclosing shapes, a matching white shape behind the artwork is usually more reliable than flood-filling the original.
