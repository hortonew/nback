#!/usr/bin/env zsh
set -euo pipefail

# Generate spoken letter audio (a-z) using macOS 'say' command.
# Output: WAV files in src/assets/letters usable by the Tauri frontend.

VOICE=${VOICE:-Alex}
RATE=${RATE:-120}        # words per minute; adjust if needed
SAMPLE_RATE=${SAMPLE_RATE:-44100}

ROOT_DIR=$(cd -- "${0:a:h}/.." && pwd)
OUT_DIR="$ROOT_DIR/src/assets/letters"

if ! command -v say >/dev/null 2>&1; then
  echo "Error: 'say' command not found. This script requires macOS." >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

echo "Generating letter audio to $OUT_DIR using voice '$VOICE'..."

for letter in {a..z}; do
  outfile="$OUT_DIR/${letter}.wav"
  # --file-format=WAVE with 16-bit little-endian PCM, mono
  say -v "$VOICE" -r "$RATE" "$letter" \
    -o "$outfile" --file-format=WAVE --data-format=LEI16@${SAMPLE_RATE} --channels=1
  echo "  ✓ $letter -> ${outfile:t}"
done

echo "Done. Files generated in: $OUT_DIR"
