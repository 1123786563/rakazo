"""Validate local evidence links and anchors without opening external resources."""
from __future__ import annotations
from collections import Counter
from functools import cache
from pathlib import Path
import json
import re
import sys
from urllib.parse import unquote, urlsplit

base=Path(__file__).resolve().parents[1]
root=base.parents[1]

@cache
def lines(path):
    return path.read_text().splitlines()

@cache
def anchors(path):
    result=set()
    for raw in lines(path):
        if not re.match(r"^#{1,6} ",raw):
            continue
        value=re.sub(r"^#{1,6} ","",raw.strip()).lower()
        value=re.sub(r"[^\w\u3400-\u9fff\- ]","",value).replace(" ","-")
        target=value
        n=0
        while target in result:
            n+=1
            target=f"{value}-{n}"
        result.add(target)
    return result

@cache
def resolve(folder,location):
    return (folder/location).resolve()

def check():
    counts=Counter()
    failures=Counter()
    for path in sorted(base.rglob("*.md")):
        relative=path.relative_to(base)
        if relative.parts[0] in {"always-on","architecture"}:
            continue
        counts["documents"]+=1
        fenced=False
        for line,raw in enumerate(lines(path),1):
            if raw.strip().startswith("```"):
                fenced=not fenced
                continue
            if fenced:
                continue
            for item in re.findall(r"\[[^\]\n]*?\]\(([^)\s]+)\)",raw):
                link=urlsplit(item)
                if link.scheme or link.netloc:
                    counts["externalReferences"]+=1
                    continue
                counts["localLinks"]+=1
                dest=resolve(path.parent,unquote(link.path)) if link.path else path
                anchor=unquote(link.fragment)
                error=None
                if not dest.is_relative_to(root) or not dest.exists():
                    error="路径不可读"
                elif anchor:
                    counts["anchors"]+=1
                    match=re.fullmatch(r"L(\d+)(?:-L?(\d+))?",anchor)
                    if match:
                        first,last=map(int,[match[1],match[2] or match[1]])
                        if not 0<first<=last<=len(lines(dest)):
                            error="行号越界"
                    elif dest.suffix==".md" and anchor not in anchors(dest):
                        error="章节不存在"
                if error:
                    failures[(str(relative),line,item,error)]+=1
        if fenced:
            failures[(str(relative),0,"","代码块未闭合")]+=1
    for (file,line,item,reason),count in list(failures.items())[:60]:
        print(f"{file}:{line} {reason} {item} ×{count}",file=sys.stderr)
    print(json.dumps({**counts,"errors":sum(failures.values())}))
    return 1 if failures else 0

if __name__=="__main__":
    sys.exit(check())
