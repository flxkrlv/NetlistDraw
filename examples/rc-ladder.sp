* Two-section RC low-pass filter
.subckt rc_ladder in out vss
R1 in mid 10k
C1 mid vss 1n
R2 mid out 10k
C2 out vss 1n
.ends
