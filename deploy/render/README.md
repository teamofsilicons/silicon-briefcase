# Render function

Last updated: 2026-12-26

An AWS Lambda function that reads one untrusted file and returns a preview picture, its text, and
for audio a light copy (Ogg Opus, mono, 32 kbit/s), which it uploads itself. The Briefcase worker
calls it with short-lived addresses. The function has no secrets and may only write its own log.

- Pictures: PDF (first page), mp4, mov, webm, mkv (a frame about 1 second in), and a waveform for
  wav, mp3, m4a, aac, ogg, opus, flac. JPEG, at most 800 px. Text: PDF, docx, xlsx, pptx, up to 1 MiB.
- `error` means that the file, or one part of it, can never work: `corrupt`, `encrypted`,
  `too_large`, `unsupported` or `too_slow`. The other parts can still be filled in.
- A failed download or upload raises instead, so the caller tries again later.
- Each part is made in its own child process with a memory limit, so a crash or a hang costs that part only.

Test (Python 3.14; on a Mac set `OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES`), in a virtualenv:

    pip install --require-hashes -r requirements.txt && python -m unittest test_handler

Build and deploy:

    ./build.sh /tmp/render.zip        # prints the size and the sha256
    aws s3 cp /tmp/render.zip s3://BUCKET/render/SHA256.zip
    aws cloudformation deploy --template-file template.yaml --stack-name silicon-briefcase-render \
      --capabilities CAPABILITY_IAM --parameter-overrides CodeBucket=BUCKET CodeKey=render/SHA256.zip
