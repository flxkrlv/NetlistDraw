* NetlistDraw example - NMOS differential pair with resistive load
.model nch NMOS
.subckt diff_pair inp inn nbias
VDD  vdd 0 1.8
VCM  inp 0 0.9
VIN  inn 0 0.9
M1   d1 inp tail 0 nch w=4u l=0.5u
M2   d2 inn tail 0 nch w=4u l=0.5u
M3   tail nbias 0 0 nch w=8u l=1u
R1   vdd d1 5k
R2   vdd d2 5k
.ends diff_pair
