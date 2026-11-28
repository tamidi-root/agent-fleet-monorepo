#!/usr/bin/env python3
"""Turn a design-canvas mockup's <style> block into a scoped, theme-aware CSS file.

Usage: python3 scripts/mockup-css.py <Screen.dc.html> <scope-class> <out.css>
Hex colors become design-system tokens (shared/ui/src/tokens.css); every selector is scoped under
.<scope-class> so screens don't leak into each other. Also used to convert inline styles: see hexvars().
"""
import re, sys

FILL = {"#00FF41": "var(--signal)"}
MAP = {
    "#050806": "var(--bg-000)", "#0A0F0B": "var(--bg-100)", "#101812": "var(--bg-200)", "#16211A": "var(--bg-300)",
    "#1C2B21": "var(--line-100)", "#457353": "var(--line-200)", "#D7FFE0": "var(--ink)", "#8FB89A": "var(--ink-muted)",
    "#5E8A6B": "var(--ink-faint)", "#5CFF83": "var(--signal-hover)", "#031206": "var(--on-signal)",
    "#0B2A14": "var(--signal-tint)", "#4CE0FF": "var(--cyan)", "#062530": "var(--cyan-tint)", "#FFB020": "var(--amber)",
    "#2A1F06": "var(--amber-tint)", "#FF5C6C": "var(--danger)", "#2B0D11": "var(--danger-tint)",
    "#00FF4140": "var(--signal-a25)", "#00FF4126": "var(--signal-a15)", "#000000B3": "var(--overlay)",
}

def hexvars(css: str) -> str:
    def decl(m):
        prop, value = m.group(1), m.group(2)
        for hx in sorted(MAP, key=len, reverse=True):
            value = re.sub(re.escape(hx) + r"(?![0-9A-Fa-f])", MAP[hx], value, flags=re.I)
        green = "var(--signal)" if prop.strip() in ("background", "background-color", "box-shadow") else "var(--signal-text)"
        value = re.sub(r"#00FF41(?![0-9A-Fa-f])", green, value, flags=re.I)
        return f"{prop}:{value}"
    return re.sub(r"([a-z-]+)\s*:\s*([^;{}]+)", decl, css)

def scope(selector: str, root: str) -> str:
    parts = []
    for sel in selector.split(","):
        sel = sel.strip()
        if sel in ("body",):
            continue
        parts.append(f".{root} {sel}")
    return ",".join(parts)

def main(src, root, out):
    html = open(src).read()
    blocks = re.findall(r"<style>(.*?)</style>", html, re.S)
    rules = []
    for block in blocks:
        for sel, body in re.findall(r"([^{}]+)\{([^{}]*)\}", block):
            scoped = scope(sel, root)
            if scoped:
                rules.append(f"{scoped} {{ {hexvars(body.strip())} }}")
    header = f"/* Generated from design/screens/{src.split('/')[-1]} by scripts/mockup-css.py; edit freely. */\n"
    open(out, "w").write(header + "\n".join(rules) + "\n")

if __name__ == "__main__":
    main(*sys.argv[1:])
