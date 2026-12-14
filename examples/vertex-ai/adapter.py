#!/usr/bin/env -S uv run --no-config --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0"]
# ///
"""Run one Studio NB3 split or repair with the active gcloud account."""
import base64
import http.client
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from PIL import Image


def require(condition, message):
    if not condition:
        raise ValueError(message)


def png(directory, name):
    require(re.fullmatch(r"[a-z][a-z0-9_-]*\.png", name), "Expected a Studio PNG filename")
    path = directory / name
    require(not path.is_symlink(), "Unexpected PNG symlink")
    return path


def request(directory, job):
    if job["mode"]=="split":
        outputs = job["outputs"]
        require(1<=len(outputs)<=6, "Expected one to six layers")
        files = [png(directory, row["file"]) for row in outputs]
        inputs = [job["input"]]
        prompt = job["prompt"]+f" Return exactly {len(files)} separate PNG images in order:\n"
        prompt += "\n".join(f"{i}. {row['description']}" for i, row in enumerate(outputs,1))
        background = "auto"
    elif job["mode"]=="repair":
        files = [png(directory, job["output"])]
        inputs = [job[k] for k in ("input","mask","reference")]
        prompt = ("Images: isolated part, white repair mask, full reference. Return one aligned "
                  "transparent PNG of the completed isolated part only. "+job["prompt"])
        background = "transparent"
    else:
        raise ValueError("Expected a split or repair request")

    blocks = []
    size = None
    for name in inputs:
        data = png(directory, name).read_bytes()
        with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
            require(size is None or image.size==size, "Input canvases must match")
            size = image.size
        blocks.append(dict(type="image",mime_type="image/png",
                           data=base64.b64encode(data).decode()))
    ratio = size[0]/size[1]
    candidates = [(1,1),(2,3),(3,2),(3,4),(4,3),(4,5),(5,4),(9,16),(16,9)]
    x,y = min(candidates,key=lambda p:abs(p[0]/p[1]-ratio))
    require(abs(x/y/ratio-1)<.01, "Pad to a supported aspect ratio before upload")
    payload = dict(model="gemini-nano-banana-3",store=False,
                   input=blocks+[dict(type="text",text=prompt)],
                   generation_config=dict(thinking_level="high"),
                   response_format=dict(type="image",mime_type="image/png",image_size="2K",
                                        background=background,aspect_ratio=f"{x}:{y}"))
    return files, size, payload


def access_token(project):
    require(re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", project),
            "Set GOOGLE_CLOUD_PROJECT to a Google Cloud project ID")
    try:
        token = subprocess.run(
            ["gcloud", "auth", "print-access-token", f"--project={project}", "--quiet"],
            check=True, stdin=subprocess.DEVNULL, capture_output=True, text=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError, UnicodeError):
        raise RuntimeError("Check the gcloud installation and run gcloud auth login") from None
    require(token and token.isascii() and token.isprintable(), "Invalid gcloud access token")
    return token


def generate(project, payload):
    token = access_token(project)
    path = f"/v1beta1/projects/{project}/locations/global/interactions"
    headers = {"Authorization":"Bearer "+token,"x-goog-user-project":project,
               "Api-Revision":"2026-05-20","Content-Type":"application/json"}
    conn = http.client.HTTPSConnection("aiplatform.googleapis.com",timeout=600)
    try:
        conn.request("POST",path,json.dumps(payload).encode(),headers)
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(f"Vertex AI returned HTTP {response.status}")
        result = json.loads(response.read())
    except (http.client.HTTPException, OSError, UnicodeError):
        raise RuntimeError("Vertex AI request failed") from None
    finally:
        conn.close()
    return [part["data"] for step in result["steps"] if step["type"]=="model_output"
            for part in step["content"] if part["type"]=="image"]


def main(path):
    files, size, payload = request(path.parent, json.loads(path.read_text(encoding="utf8")))
    images = generate(os.getenv("GOOGLE_CLOUD_PROJECT", ""), payload)
    require(len(images)==len(files), "Unexpected layer count")
    for filename,data in zip(files,images):
        raw = base64.b64decode(data,validate=True)
        with png(path.parent, "raw_"+filename.name).open("xb") as original:
            original.write(raw)
        with Image.open(io.BytesIO(raw), formats=["PNG"]) as image:
            require(abs(image.width*size[1]/(image.height*size[0])-1)<.01, "Unexpected layer aspect ratio")
            layer = image.convert("RGBA")
            low, high = layer.getchannel("A").getextrema()
            require(low<255 and high>0, "Opaque or empty layer")
            layer.resize(size,Image.Resampling.LANCZOS).save(filename)


if __name__ == "__main__":
    try:
        main(Path(sys.argv[1]))
    except (ValueError, RuntimeError, OSError, KeyError, TypeError, IndexError) as error:
        sys.exit(f"Vertex AI adapter: {error}. Check usage before retrying.")
