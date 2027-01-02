#!/usr/bin/env python3
"""Builds app/sofia-sans.woff2 (slice 93), the one typeface.

A file over about 14 KB takes the phone one more round trip before the first
screen is complete, which put the pages past their 2.5 s. So this one holds
weights 400 to 800, the characters Portuguese uses, tabular figures, kerning
that is the same at every weight and only where it can be seen, and outlines
on a 500-unit grid (a tenth of a pixel in the largest title).

    pip install fonttools brotli
    npm pack @fontsource-variable/sofia-sans && tar xzf fontsource-*.tgz
    python3 scripts/build-font.py package/files/sofia-sans-latin-wght-normal.woff2
"""
import os
import sys

from fontTools.subset import Options, Subsetter, save_font
from fontTools.ttLib import TTFont
from fontTools.ttLib.scaleUpem import scale_upem
from fontTools.varLib.instancer import instantiateVariableFont

TEXT = (
    ''.join(c for c in map(chr, range(0x20, 0x7F)) if c not in '^`{}~\\')
    + '\u00a0§ª«°²·º»×−–—‘’“”…‹›'
    + 'ÀÁÂÃÇÉÊÍÓÔÕÚÜàáâãçèéêëíñóôõöúü'
)
OUT = 'app/sofia-sans.woff2'


def fix_kerning(table):
    """Drops the per-weight deltas: what is left is the kerning at 400."""
    for lookup in table.LookupList.Lookup:
        for st in lookup.SubTable:
            st = getattr(st, 'ExtSubTable', st)
            values = []
            if getattr(st, 'PairSet', None):
                values = [(r.Value1, r.Value2) for s in st.PairSet for r in s.PairValueRecord]
            elif getattr(st, 'Class1Record', None):
                values = [(r.Value1, r.Value2) for c in st.Class1Record for r in c.Class2Record]
            for pair in values:
                for v in pair:
                    if v is None:
                        continue
                    if hasattr(v, 'XAdvDevice'):
                        del v.XAdvDevice
                    if abs(getattr(v, 'XAdvance', 0)) < 10:
                        v.XAdvance = 0
            for f in ('ValueFormat1', 'ValueFormat2'):
                if hasattr(st, f):
                    setattr(st, f, getattr(st, f) & 0x0F)


def lighten(font, tolerance):
    """Leaves out the per-weight moves of points that land within `tolerance`
    units of where their neighbours put them anyway."""
    glyf, metrics = font['glyf'], font['hmtx'].metrics
    for name, variations in font['gvar'].variations.items():
        coordinates, control = glyf._getCoordinatesAndControls(name, metrics)
        for v in variations:
            v.optimize(coordinates, control.endPts, tolerance=tolerance, isComposite=control.numberOfContours == -1)


font = instantiateVariableFont(TTFont(sys.argv[1]), {'wght': (400, 400, 800)})
fix_kerning(font['GPOS'].table)
o = Options()
o.layout_features = ['kern', 'tnum']
o.hinting = False
o.flavor = 'woff2'
o.name_IDs = [0, 1, 2, 13]
s = Subsetter(o)
s.populate(text=TEXT)
s.subset(font)
if 'GDEF' in font:
    del font['GDEF']
lighten(font, 3)
scale_upem(font, 500)
lighten(font, 1.5)
save_font(font, OUT, o)
print(f'{OUT}: {os.path.getsize(OUT)} bytes')
