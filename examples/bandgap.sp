* NetlistDraw example - simplified bandgap reference
* PMOS mirror feeds two diode-connected PNPs with a 10:1 area ratio.
.subckt bandgap vref
VDD  vdd 0 3.3
M1   n1 n1 vdd pch w=10u l=1u
M2   n2 n1 vdd pch w=10u l=1u
M3   n3 n1 vdd pch w=10u l=1u
Q1   n2 n2 0   npn area=8
Q2   n3 n3 0   npn area=1
R1   n3 vref 10k
R2   vref 0 40k
.ends bandgap
