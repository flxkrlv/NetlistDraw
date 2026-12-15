* Self-biased cascoded NMOS mirror with explicit bulk nodes
.model nch NMOS
.subckt cascode out VDD VSS
M1 a a VSS VSS nch w=10u l=1u
M2 b a VSS VSS nch w=10u l=1u
M3 ref ref a VSS nch w=10u l=1u
M4 out ref b VSS nch w=10u l=1u
Iref VDD ref 10u
RL VDD out 20k
.ends
