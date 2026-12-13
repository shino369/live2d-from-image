"""Compile rig presets, ingest NB3 layers and check rendered motion."""
import argparse
import base64
import http.client
import io
import os
import json
import math
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import live2d_pipeline as pipeline
from rig_tools import audit, fit, load_image, register, swing


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def save(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False), encoding="utf8")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def identifier(name):
    require(re.fullmatch("[a-z][a-z0-9_-]*", name), f"Invalid part ID {name}")
    return name


def calibrate(probe):
    """Remove head similarity motion before fitting the two authored probes."""
    if "samples" not in probe:
        return probe
    samples = np.asarray(probe["samples"],dtype=float)
    steps = np.asarray(probe["steps"],dtype=float)
    require(samples.shape==(4,3,2) and steps.shape==(2,) and np.all(steps!=0)
            and np.isfinite(samples).all() and np.isfinite(steps).all(),"Invalid calibration samples")
    a,b,p = (samples[:,:,0]+1j*samples[:,:,1]).T
    require(np.all(abs(b-a)>1e-6),"Coincident head landmarks")
    q = (p-a)/(b-a)*(b[0]-a[0])
    xy = np.column_stack((q.real,q.imag))
    return dict(response=(xy[1:3]-xy[0]).T/steps,residual=xy[3]-xy[0],
                fraction=probe.get("fraction",.5))


def compile_rig(rows, plan):
    """Compile named layers into a PSD2Live post-rig and independent expressions."""
    layers = {r["id"]: r for r in rows}
    require(len(layers) == len(rows) > 0, "Empty or duplicate layers")
    for row in rows:
        identifier(row["id"])
    if "mouth" in plan:
        roles = {"closed":["mouth","closed"], "cavity":["mouth","open"],
                 "tongue":["tongue"], "fang":["teeth","upper"],
                 "lower":["mouth","lowerline"], "upper":["mouth","upperline"]}
        mouth = plan["mouth"]
        require({"closed","cavity","upper","lower"} <= mouth.keys() <= roles.keys(),
                "Expected closed, cavity, lower and upper mouth roles")
        ordered = [mouth[k] for k in roles if k in mouth]
        require([name for name in layers if name in ordered]==ordered,
                "Check mouth layer IDs and back-to-front order")
        for role, name in mouth.items():
            layers[name]["tags"] = roles[role]
        require(all(r["id"] in ordered or "mouth" not in r["tags"] for r in rows),
                "Remove the old mouth sprite before fitting")
    for back, front in plan.get("order", []):
        require(list(layers).index(back) < list(layers).index(front), f"{back} must be behind {front}")
    if plan.get("check_neck", True):
        necks = [i for i,r in enumerate(rows) if "neck" in r["tags"]]
        for i, row in enumerate(rows):
            if {"hair","back"} <= set(row["tags"]):
                require(all(i < n for n in necks), f"{row['id']} must be behind the neck")

    rig = read(HERE.parent/"examples/post_rig.json")
    physics = rig["physics_modifiers"][0]
    axes, chains = [], []
    rig.update(author_axes=axes, physics_modifiers=chains)
    rig["web_ui"]["title"] = plan.get("name","Avatar")
    rig["web_ui"]["camera"] = plan.get("camera", True)
    rig["vts_tracking"] = plan.get("vts_tracking", True)
    rig["disable_modifiers"].extend(["eye.see-through","brow.see-through","simulation","outfit.creature"])
    if plan.get("compact_310"):
        rig["disable_modifiers"].append("brow.blink")
    rig["modifier_updates"] = plan.get("modifier_updates",{})
    expressions = []
    presets = read(HERE.parent/"examples/expressions.json") if plan.get("presets",True) else {}
    for name, values in (presets | plan.get("expressions", {})).items():
        expressions.append(dict(id="exp_"+identifier(name),name=name,entries=[
            dict(parameter=pid, value=value, blend="OVERWRITE") for pid,value in values.items()]))
    outfits = plan.get("outfits", [])
    used = set()
    for index, group in enumerate(outfits):
        require(group, "Empty costume")
        for name in group:
            require(name in layers and name not in used, f"Unknown or repeated costume layer {name}")
            used.add(name)
            layers[name]["variant"] = dict(type="switch", parameter="ParamOutfit", switch_id=index)
        if index:
            label = f"Outfit {index+1}"
            rig["web_ui"].setdefault("prop_expression_ids",[]).append(f"look_{index}")
            rig["web_ui"]["toggles"].append(dict(id=f"look_{index}",label=label,
                exclusive_group="costume",parameter="ParamOutfit",off_value=0,on_value=index))
            expressions.append(dict(id=f"look_{index}",name=label,entries=[
                dict(parameter="ParamOutfit", value=index, blend="OVERWRITE")]))

    # Keep measured XY residuals on the head axes. A separate pose driver
    # would need its own mapping in every host.
    corrections = {}
    for probe in plan.get("corrections", []):
        axis, target, key = probe["axis"], probe["target"], probe["key"]
        require(axis in ("ParamAngleX","ParamAngleY") and target in layers and
                math.isfinite(key) and 0 < abs(key) <= 45, "Expected a layer and nonzero head key")
        delta = fit(calibrate(probe))["delta"]
        corrections.setdefault(axis, []).append(dict(target="layer:"+target,value=key,
            operations=[dict(type="translate",delta=delta)]))
    for axis, shapes in corrections.items():
        axes.append(dict(summary="Measured correction",parameter=dict(id=axis),shapes=shapes))

    drivers = set()
    for chain in plan.get("swings", []):
        pid, targets, pivot = chain["id"], chain["layers"], chain["pivot"]
        require(re.fullmatch("Param[A-Za-z0-9_]{1,35}", pid) and pid not in drivers,
                f"Duplicate or invalid driver {pid}")
        drivers.add(pid)
        require(targets and set(targets) <= layers.keys() and len(pivot)==2 and
                all(0 <= v <= 1 for v in pivot), "Check swing layers and pivot")
        shapes = []
        for target in targets:
            for sign in (-1, 1):
                if "strand" in chain:
                    strand = chain["strand"]
                    ops = swing(dict(strand,travel=sign*strand["travel"]))["operations"]
                else:
                    ops = [dict(type="rotate",degrees=sign*chain["degrees"],pivot=pivot)]
                shapes.append(dict(target="layer:"+target,value=sign,operations=ops))
        axes.append(dict(summary=pid,parameter=dict(id=pid,name=pid,min=-1,max=1,default=0),shapes=shapes))
        chains.append(dict(physics, id="Phys"+pid[5:], name=pid, layer_ids=targets,
            inputs=chain.get("inputs",physics["inputs"]),
            outputs=[dict(parameter=pid,vertex=1,scale=chain.get("scale",2.25))]))
    return rig, expressions


def paired_layers(layout, folder, plan):
    """Separate combined bilateral masks at an artist-selected canvas X."""
    names = {"eyewhite":["eye","white"],"eyelash":["eye","lash"],
             "irides":["eye","iris"], "eyebrow":["brow"], "handwear":["arm"]}
    middle = plan.get("mid_x",layout["canvas"]["width"]//2)
    rows = []
    for row in layout["layers"]:
        label = row["name"]
        if label not in names:
            row.setdefault("tags",["object"])
            rows.append(row)
            continue
        rect = row["rect"]
        left, top = int(rect["left"]), int(rect["top"])
        im = load_image(folder, row["image"]["path"])
        split = middle-left
        require(type(split) is int and 0 < split < im.width, f"Check mid_x for {label}")
        for side, x, end in (("right",0,split),("left",split,im.width)):
            half = im.crop((x,0,end,im.height))
            bounds = half.getbbox()
            require(bounds, f"Empty {label} on character {side}. Check mid_x")
            part = half.crop(bounds)
            name = label+"_"+side
            file = f"parts/{name}.png"
            part.save(folder/file)
            size = dict(width=part.width,height=part.height)
            rows.append(dict(row, id=name,name=name,tags=[*names[label],side],
                             image=dict(path=file,**size),
                             rect=dict(left=left+x+bounds[0],top=top+bounds[1],**size)))
    layout["layers"] = rows


def fit_mouth(layout, folder, spec):
    """Keep the approved closed stroke and mesh three matching open shapes at 4x."""
    rows = layout["layers"]
    source = spec["source"]
    require([r["id"] for r in rows if "mouth" in r["tags"]]==[source],
            "Select exactly one closed mouth source")
    i = [r["id"] for r in rows].index(source)
    original = rows[i]
    box = original["rect"]
    width = int(box["width"])
    height = spec.get("height",round(.65*width))
    x,y = int(box["left"]), round(box["top"]+box["height"]*.4-width*.12)
    require(8 <= height <= 2*width and width >= 10 and x>=0 and y>=0 and
            x+width<=layout["canvas"]["width"] and y+height<=layout["canvas"]["height"],
            "Mouth needs space inside the canvas")
    # Shared corner points avoid seams as ParamMouthOpenY opens.
    v,u = np.mgrid[:height*4,:width*4]
    t = ((u+.5)/(width*4)-.5)/.44
    t2 = np.maximum(0,1-t*t)
    top = height*4*(.22-.08*t2)
    bottom = height*4*(.22+.67*np.sqrt(t2))
    line = spec.get("ink","#802e33")
    def mesh(role, mask, colour):
        name = source+"_"+role
        path = "parts/"+name+".png"
        require(not (folder/path).exists(), f"Existing mouth asset {name}")
        image = Image.new("RGBA",(width*4,height*4),colour)
        if role=="open":
            tongue = ((t/.94)**2+((v/(height*4)-1)/.41)**2)<1
            image.paste(spec.get("tongue","#ff9494"),(0,0,width*4,height*4),
                        Image.fromarray(tongue))
        image.putalpha(Image.fromarray(((t2>0) & mask).astype("uint8")*255))
        image.save(folder/path)
        return dict(original,id=name,name=name,tags=["mouth",role],
                    rect=dict(left=x,top=y,width=width,height=height),
                    image=dict(path=path,width=width*4,height=height*4))
    rows[i:i+1] = [dict(original,tags=["mouth","closed"]),
                   mesh("open",(v>=top-1)&(v<=bottom+1),spec.get("fill","#bf4756")),
                   mesh("lowerline",abs(v-bottom)<=width*.125,line),
                   mesh("upperline",abs(v-top)<=width*.125,line)]


def build(args, plan):
    """Start from one local drawing, a cached split, or a registered parts map."""
    out = args.output.resolve()
    source = args.input.resolve()
    dest = out/"layers"
    if source.suffix.lower()==".json":
        save(out/"registration.json",register(source,dest))
        layout = read(dest/"layout.json")
    else:
        load_image(source.parent,source.name)
        psd = args.psd
        if not psd:
            require(args.through and args.python, "Supply --through and --python or --psd")
            root = args.through.resolve()
            entry = root/"inference/scripts/inference_psd.py"
            require(entry.is_file(), "Expected a See-through checkout")
            boot = ("import sys,runpy;sys.path.insert(0,'common');"
                    "runpy.run_path('inference/scripts/inference_psd.py',run_name='__main__')")
            subprocess.run([str(args.python.absolute()),"-B","-X","utf8","-c",boot,
                            "--srcp",str(source),"--save_dir",str(out/"split"),
                            "--save_to_psd","--disable_progressbar"],cwd=root,check=True)
            psd = out/"split"/(source.stem+".psd")
        layout = pipeline.build_single_image_layout(source,psd,dest)
        paired_layers(layout,dest,plan)
    layers = {r["id"]:r for r in layout["layers"]}
    for name,tags in plan.get("tags",{}).items():
        layers[name]["tags"] = tags
    if "closed_stroke" in plan:
        require("mouth" not in plan,"Choose one mouth template")
        fit_mouth(layout,dest,plan["closed_stroke"])
    rig, expressions = compile_rig(layout["layers"],plan)
    save(dest/"layout.json",layout)
    save(out/"rig.json",rig)
    save(out/"expressions.json",expressions)
    limits = plan.get("min_visible",{})
    retained = visibility(layout["layers"],dest,limits)
    hidden = [k for k in retained if retained[k]<limits[k]]
    if hidden:
        return dict(ok=False,hidden=hidden,visible=retained)
    if plan.get("presets",True):
        needed = [["face"],["mouth"]]+[["eye",kind,side] for kind in ("white","iris","lash")
                                        for side in ("right","left")]
        missing = [" ".join(tags) for tags in needed
                   if not any(set(tags)<=set(row["tags"]) for row in layout["layers"])]
        require(not missing, "Missing expression layers: "+", ".join(missing)+
                ". Inspect layers/layout.json and repair the split, or disable presets for a partial rig.")
    report = pipeline.run_p2l_pipeline(out_dir=out/"model", name=plan.get("name","avatar"),
        p2l_dir=pipeline.discover_p2l_dir(args.app), app_version=args.version,
        face_rect=plan.get("face_rect",""),layout_path=dest/"layout.json",
        post_rig_path=out/"rig.json",expressions_path=out/"expressions.json")
    checks = [report["moc3_validation"],report["vts_validation"]]
    losses = report["export_losses"]
    warnings = report["post_rig_summary"]["warnings"]
    grids = {target: [loss["object"] for loss in (export.get("result") or {}).get("losses",[])
                      if loss.get("handling")=="approximated" and "keyform grid" in loss.get("note","")]
             for target,export in report["exports"].items() if target in ("moc3","vtube-studio")}
    if plan.get("strict_grids") and any(grids.values()):
        warnings = [*warnings,"Inspect keyform approximations in grids"]
    ok = (not warnings and all(v["ok"] for v in checks+list(report["exports"].values()))
          and pipeline.accepted_losses(losses,args.allow_deformer_renames,checks))
    return dict(ok=ok, grids=grids, visible=retained, layers=len(layout["layers"]), warnings=warnings, dropped=losses["total_dropped"],
                renames=losses["deformer_id_warnings"],approximated=losses["total_approximated"])


def local_travel(points, indices):
    """Measure tip movement in the rest frame of two attachment vertices."""
    require(len(indices)==3 and all(type(i) is int and 0<=i<points.shape[1] for i in indices)
            and len(set(indices))==3, "Expected two anchor indices and a tip")
    xy = points[:,:,0]+1j*points[:,:,1]
    a,b,tip = xy[:,indices].T
    require(np.all(abs(b-a)>1e-6),"Collapsed attachment")
    local = (tip-a)/(b-a)
    return float(np.max(abs(local-local[0]))*abs(b[0]-a[0]))


def visibility(rows, folder, limits):
    """Measure retained neutral alpha inside each requested layer's rectangle."""
    def bounds(row):
        r = row["rect"]
        return tuple(round(r[k]) for k in ("left","top","width","height"))

    def alpha(row,w,h):
        image = load_image(folder,row["image"]["path"])
        return np.asarray(image.convert("RGBA").resize((w,h)).getchannel("A"),
                          dtype=float)*(row.get("opacity",1)/255)

    active = [r for r in rows if r.get("visible",True) and
              r.get("variant",{}).get("switch_id",0)==0]
    values = {}
    for i,row in enumerate(active):
        name = row["id"]
        if name not in limits:
            continue
        require(0<=limits[name]<=1,"Expected visibility fraction")
        x,y,w,h = bounds(row)
        visible = alpha(row,w,h)
        total = visible.sum()
        for cover in active[i+1:]:
            a,b,c,d = bounds(cover)
            l,t,r,u = max(a,x),max(b,y),min(x+w,a+c),min(y+h,b+d)
            if l<r and t<u:
                visible[t-y:u-y,l-x:r-x] *= 1-alpha(cover,c,d)[t-b:u-b,l-a:r-a]
        values[name] = float(visible.sum()/total) if total else 0
    require(values.keys()==limits.keys(),"Unknown or inactive visibility target")
    return values


def compare(folder, golden, plan):
    """Check motion and rendered pixels independently."""
    trace = read(folder/"trace.json")
    result = audit(trace)
    span = float(np.ptp([f["driver"] for f in trace["frames"]]))
    if "attachment" in plan:
        p = np.asarray([f["vertices"] for f in trace["frames"]],dtype=float)
        result["local_px"] = local_travel(p.reshape(len(p),-1,2),plan["attachment"])
    require("min_local_px" not in plan or "attachment" in plan,"Provide attachment indices")
    if "root_tip" in plan:
        root,tip = plan["root_tip"]
        vertices = np.asarray([f["vertices"] for f in trace["frames"]],dtype=float)
        points = vertices.reshape(len(vertices),-1,2)
        require(root!=tip and all(type(i) is int and 0<=i<points.shape[1] for i in (root,tip)),
                "Expected two distinct root and tip vertex indices")
        relative = points[:,tip]-points[:,root]
        result["relative_motion"] = float(np.linalg.norm(relative-relative[0],axis=1).max())
        # Compare repeated neutral crossings to exclude static yaw keyforms.
        neutral = [i for i,f in enumerate(trace["frames"]) if abs(f.get("yaw",1))<1e-5]
        result["return_px"] = max((float(np.linalg.norm(relative[i]-relative[j]))
                                   for n,i in enumerate(neutral) for j in neutral[:n]),default=0.)
    require("min_return_px" not in plan or "root_tip" in plan,"Provide root_tip")
    require("min_relative_motion" not in plan or "root_tip" in plan, "Provide root_tip")
    actual = load_image(folder,"turns.png").convert("RGB")
    baseline = load_image(golden.parent,golden.name).convert("RGB")
    require(actual.size==baseline.size,"Pose sheets have different sizes")
    diff = ImageChops.difference(actual,baseline)
    diff.save(folder/"difference.png")
    errors = []
    for x,y,w,h in plan.get("regions",[]):
        require(0<=x<x+w<=actual.width and 0<=y<y+h<=actual.height, "Region outside sheet")
        errors.append(float(np.mean(diff.crop((x,y,x+w,y+h)))))
    mae = float(np.mean(diff))
    passed = (not result["inverted_frames"] and not result["collapsed_frames"] and
              mae<=plan.get("max_mae",3) and max(errors,default=0)<=plan.get("max_region_mae",5)
              and span>=plan.get("min_driver_span",.01)
              and result.get("local_px",0)>=plan.get("min_local_px",0)
              and result.get("return_px",0)>=plan.get("min_return_px",0)
              and result.get("relative_motion",0)>=plan.get("min_relative_motion",0)
              and result["max_travel_px"]>=plan.get("min_motion",0)
              and result["longest_limit_s"]<=plan.get("max_limit_s",.25))
    return dict(result,ok=passed,mae=mae,region_mae=errors,driver_span=span)


def gemini(out, job, key):
    """One explicit Interactions request. Never follow redirects or retry paid calls."""
    require(key and key.isascii() and key.isprintable(), "Check GEMINI_API_KEY")
    size = load_image(out, job["input"]).size
    ratio = size[0]/size[1]
    candidates = [(1,1),(2,3),(3,2),(3,4),(4,3),(4,5),(5,4),(9,16),(16,9)]
    x,y = min(candidates,key=lambda p:abs(p[0]/p[1]-ratio))
    require(abs(x/y/ratio-1)<.01, "Pad to a supported aspect ratio before upload")
    split = job["mode"]=="split"
    if split:
        files = [r["file"] for r in job["outputs"]]
        prompt = job["prompt"]+f" Return exactly {len(files)} separate PNG images in order:\n"
        prompt += "\n".join(f"{i}. {r['description']}" for i,r in enumerate(job["outputs"],1))
        inputs = [job["input"]]
    else:
        files = [job["output"]]
        inputs = [job[k] for k in ("input","mask","reference")]
        prompt = ("Images: isolated part, white repair mask, full reference. Return one aligned "
                  "transparent PNG of the completed isolated part only. "+job["prompt"])
    blocks = [dict(type="image",mime_type="image/png",
                   data=base64.b64encode((out/f).read_bytes()).decode()) for f in inputs]
    payload = dict(model="gemini-nano-banana-3",store=False,
                   input=blocks+[dict(type="text",text=prompt)],
                   generation_config=dict(thinking_level="high"),
                   response_format=dict(type="image",mime_type="image/png",image_size="2K",
                                        background="auto" if split else "transparent",
                                        aspect_ratio=f"{x}:{y}"))
    conn = http.client.HTTPSConnection("generativelanguage.googleapis.com",timeout=600)
    try:
        conn.request("POST","/v1beta/interactions",json.dumps(payload).encode(),
                     {"x-goog-api-key":key,"Api-Revision":"2026-05-20","Content-Type":"application/json"})
        response = conn.getresponse()
        require(response.status==200,f"Gemini returned HTTP {response.status}. No retry attempted.")
        result = json.loads(response.read())
    except (http.client.HTTPException, UnicodeError, OSError):
        raise RuntimeError("Gemini request failed. Check usage before retrying.") from None
    finally:
        conn.close()
    images = [part["data"] for step in result.get("steps",[]) if step.get("type")=="model_output"
              for part in step["content"] if part.get("type")=="image"]
    require(len(images)==len(files),"Unexpected layer count. Inspect the request before retrying.")
    for filename,data in zip(files,images):
        raw = base64.b64decode(data,validate=True)
        with Image.open(io.BytesIO(raw),formats=["PNG"]) as im:
            require(abs(im.width/im.height/ratio-1)<.01,"Gemini changed aspect ratio")
            require(im.convert("RGBA").getchannel("A").getextrema()[0]<255,"Opaque layer returned")
            (out/("raw_"+filename)).write_bytes(raw)
            im.convert("RGBA").resize(size,Image.Resampling.LANCZOS).save(out/filename)


def nb3(args):
    """Replay a reviewed result, or run an explicitly chosen local adapter."""
    plan = read(args.input)
    base, out = args.input.resolve().parent, args.output.resolve()
    ref = load_image(base,plan["reference"])
    ref.save(out/"reference.png")
    rows = plan["layers"]
    require(rows and len({identifier(r["id"]) for r in rows})==len(rows), "Duplicate or empty parts")
    pending = [r for r in rows if "file" not in r]

    # Stage all local dependencies before the first potentially billable call.
    require(ref.getchannel("A").getextrema()[1]>=128,"Empty reference")
    def stage(item, filename):
        if "file" in item:
            source = load_image(base,item["file"])
            require(source.size==ref.size and source.getbbox(),"Expected a nonempty full-canvas layer")
            source.save(out/filename)
        else:
            desc = item.get("description")
            require(isinstance(desc,str) and desc.strip(),"Missing layer or repair description")

    for row in rows:
        name = row["id"]
        tags = row.get("tags",[])
        require(isinstance(tags,list) and all(isinstance(t,str) for t in tags),"Invalid tags")
        stage(row,"split_"+name+".png")
        if "repair" in row:
            patch = row["repair"]
            stage(patch,"fill_"+name+".png")
            mask = load_image(base,patch["mask"])
            require(mask.getchannel("A").getextrema()==(255,255), "Use an opaque grayscale mask")
            mask = mask.convert("L")
            require(mask.size==ref.size and mask.getbbox(), "Invalid completion mask")
            mask.save(out/("mask_"+name+".png"))

    def request(name, data):
        job = out/(name+".json")
        save(job,data)
        if args.gemini:
            gemini(out, data, os.environ.get("GEMINI_API_KEY"))
            return
        require(args.adapter, f"Prepared {job}. Supply --adapter or replay approved PNGs")
        subprocess.run([str(args.adapter.resolve()),str(job)],cwd=out,check=True)

    if pending:
        require(len(pending)<=6,"Split at most six outputs per request")
        request("split",dict(mode="split",input="reference.png",
            prompt="Separate into full-canvas transparent PNGs in source coordinates. Complete hidden roots. Preserve visible linework. No labels or contact sheet.",
            outputs=[dict(file="split_"+r["id"]+".png",description=r["description"]) for r in pending]))
    for row in rows:
        name = row["id"]
        image = load_image(out,"split_"+name+".png")
        require(image.size==ref.size and image.getbbox(),"NB3 needs nonempty full-canvas layers")
        if "repair" in row:
            patch = row["repair"]
            mask = load_image(out,"mask_"+name+".png").convert("L")
            if "file" not in patch:
                image.save(out/("base_"+name+".png"))
                request("repair_"+name,dict(mode="repair",input="base_"+name+".png",
                    mask="mask_"+name+".png",reference="reference.png",prompt=patch["description"],
                    output="fill_"+name+".png"))
            fill = load_image(out,"fill_"+name+".png")
            require(fill.size==image.size, "Completion changed canvas")
            require(ImageChops.multiply(fill.getchannel("A"),mask).getbbox(),
                    "No visible repair inside mask")
            image = Image.composite(fill,image,mask)
        row["file"]="part_"+name+".png"
        image.save(out/row["file"])
    parts = out/"parts.json"
    save(parts, dict(reference="reference.png",layers=[
        dict(id=r["id"],file=r["file"],tags=r.get("tags",["object"])) for r in rows]))
    return dict(ok=True,**register(parts,out/"layers"))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode",required=True)
    for name in ("build","qa","nb3"):
        cmd = modes.add_parser(name)
        cmd.add_argument("input",type=Path)
        cmd.add_argument("output",type=Path)
        if name!="nb3":
            cmd.add_argument("--plan",type=Path)
    build_cmd = modes.choices["build"]
    for option in ("python","through","psd","app"):
        build_cmd.add_argument("--"+option,type=Path)
    build_cmd.add_argument("--version",default="3.10.0")
    build_cmd.add_argument("--allow-deformer-renames",action="store_true")
    provider = modes.choices["nb3"].add_mutually_exclusive_group()
    provider.add_argument("--adapter",type=Path)
    provider.add_argument("--gemini",action="store_true",help="Send artwork to the paid Gemini API")
    qa = modes.choices["qa"]
    qa.add_argument("--baseline",required=True,type=Path)
    qa.add_argument("--mesh",required=True)
    qa.add_argument("--driver",required=True)
    args = parser.parse_args(argv)
    try:
        output = args.output.resolve()
        output.mkdir(parents=True,exist_ok=False)
        if args.mode=="nb3":
            report = nb3(args)
        else:
            plan = read(args.plan) if args.plan else {}
            if args.mode=="build":
                report = build(args,plan)
            else:
                subprocess.run(["node",str(HERE.parent/"e2e/capture.e2e.mjs"),
                                str(args.input),args.mesh,args.driver,str(output/"capture")],check=True)
                report = compare(output/"capture",args.baseline.resolve(),plan)
        save(output/"summary.json",report)
        print(json.dumps(report))
        return int(not report["ok"])
    except (ValueError, TypeError, KeyError, AttributeError, OSError, RuntimeError,
            subprocess.CalledProcessError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2


if __name__=="__main__":  # pragma: no cover
    sys.exit(main())
