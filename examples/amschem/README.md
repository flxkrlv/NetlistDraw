# AMSchem Core40 examples

These Spectre netlists are benchmark examples supplied by the user in
`AMSchem-core40-dataset.zip`. The selected files are unchanged source netlists
from the corresponding case directories in the archive.

Upstream benchmark: <https://www.amschem.com/benchmark>

Cases included:

- Bandgap-06, Bandgap-14, Bandgap-15
- Comparator easy-03 and medium-01
- DIDO medium-02
- DISO easy-01
- LDO medium-02
- SISO-01

The supplied archive contained no separate license or attribution manifest.
These fixture files are attributed to AMSchem and are not relicensed by
NetlistDraw's MIT license. Consult the benchmark maintainers for redistribution
terms.

## Analog Canvas comparison

The `canvas-demo/` copies of Bandgap 14, DISO easy 01, and LDO medium 02
preserve the original devices, connections, and port order. They add generic
device declarations and illustrative values (`1k`, `1p`, `20u`, and
MOS `w=2u l=1u`) where needed for native Analog Canvas import. Both sides of
the demo use these same copies. The editable `.icproj.json` files are for
schematic layout comparison; the added values do not characterize the
benchmark circuits.
