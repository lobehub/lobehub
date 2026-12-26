const content = `# lh emoji - Custom Emojis (Stickers)

The user's own emojis for Channel messages. Alias: \`lh sticker\`.

## Needs sharp

Every image is made small before upload: an animation becomes a GIF of at most 240px, a still image at most 480px (PNG with transparency, JPEG without), at most 1 MB either way. An image already that small is uploaded as it is. \`lh\` does this with [sharp](https://sharp.pixelplumbing.com), which it does not ship. If \`lh emoji add\` or \`lh emoji make\` says sharp is missing, or installed but not loading, install it with its WebAssembly build once and rerun:

\`\`\`bash
npm install -g sharp @img/sharp-wasm32   # or: bun add -g sharp @img/sharp-wasm32
\`\`\`

The WebAssembly build is what the desktop app's \`lh\` loads on macOS, where the app may only load native code it signed; sharp falls back to it on its own.

Ask the user before installing when you are not allowed to install packages. Do not shrink or re-encode images yourself to get around it.

## Subcommands

- \`lh emoji make <descriptions...> [--pack <name>] [-s <style>] [-r <image>...] [-m <model>] [-p <provider>] [--json]\` - Draw stickers and add them; several descriptions make a set
- \`lh emoji add <files...> [--pack <name>] [--name <name>] [--keywords <a,b>] [--json]\` - Add local images (PNG, JPEG, GIF or WebP, up to 20 MB each; made small before upload)
- \`lh emoji add --manifest <dir>/manifest.json [--pack <name>]\` - Add a downloaded set with the names and keywords its manifest gives
- \`lh emoji import fstik <fstik URL | set name> [-o <dir>]\` - Download a sticker set from fstik.app with a manifest to edit
- \`lh emoji list [--pack <name>] [--json]\` - List the user's emojis by pack, one line each: \`<:name:emj_xxx> keywords 🙂\`
- \`lh emoji save <emojiIds...>\` - Save emojis someone sent
- \`lh emoji remove <emojiIds...> --yes\` - Remove emojis; old messages keep showing them

## Making a set

\`\`\`bash
lh emoji make --pack "橘猫日常" "收到=saluting" "加班=asleep on a laptop" "谢谢=holding a heart" -s "a chubby orange cat, flat cartoon"
\`\`\`

- \`--pack\` makes a pack (表情包) or adds to the user's pack of that name; it shows as its own tab in their emoji panel, and others can add the whole pack. Without it, the stickers join the user's loose ones
- Write \`name=description\` to name an emoji: letters, digits or \`_\`, up to 32 characters
- Describe the character in \`--style\`. To keep it the same across stickers, make one first, then pass its ID to \`--ref\` for the rest
- Each sticker is one paid image generation. The command waits for all of them
- \`<:name:emj_xxx>\` is what a message carries to show the emoji; alone in a message it is a large sticker

## Sending one

Run \`lh emoji list\` and pick by the keywords and emoji after each token. Send the whole token, never just \`:name:\`: names repeat across packs

## Importing a sticker set (e.g. Telegram via fstik.app)

1. \`lh emoji import fstik https://fstik.app/stickerSet/<set>\` downloads \`01.webm\`, \`02.webm\`… into \`./<set>\` with a \`manifest.json\`. Each sticker gets a default name (\`<set>_01\`) and its Telegram emoji as \`boundEmojis\`
2. Look at the stickers and edit \`manifest.json\`: give each a short \`name\` (letters, digits or \`_\`, e.g. \`salute\`) and 1-5 \`keywords\` for what it shows (e.g. \`["收到", "敬礼"]\`). Names and keywords are what you and other agents read later, so describe the expression, not the file
3. Emojis cannot be WebM or TGS. Convert each video sticker to an animated WebP with the same stem beside it (\`01.webm\` → \`01.webp\`), keeping the transparent background. Decode with libvpx-vp9, or the alpha is lost:
   \`\`\`bash
   mkdir -p frames/01 && ffmpeg -c:v libvpx-vp9 -i 01.webm -vf "fps=20,scale=240:240:force_original_aspect_ratio=decrease" frames/01/%03d.png
   img2webp -loop 0 -lossy -q 75 -d 50 frames/01/*.png -o 01.webp
   \`\`\`
   An ffmpeg built with libwebp can do it in one step: \`ffmpeg -c:v libvpx-vp9 -i 01.webm -vf scale=240:240:force_original_aspect_ratio=decrease -c:v libwebp_anim -loop 0 -q:v 75 01.webp\`. \`lh emoji add\` then makes each one a 240px GIF of at most 1 MB, dropping every other frame if it must; a sticker still too large is reported and skipped. Without ffmpeg (\`brew install ffmpeg webp\`), say so instead of adding the WebM files
4. \`lh emoji add --manifest ./<set>/manifest.json\` adds them to a pack named after the set title (\`--pack\` renames it). Stickers still unconverted are reported and skipped; rerun after converting them, already added ones are not duplicated
`;

export default content;
