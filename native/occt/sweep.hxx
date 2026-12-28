#pragma once
#include "bridge_internal.hxx"

struct SweepOptions {
    int orientation,transition,correction,contact,correspondence,reverse,guide_reverse;
    double frame[12],rotation,end_scale;
    int separated_coil; // 0 ordinary Sweep, 1 ideal clearance, 2 inconclusive rectangle
};

// Profiles are wires or planar faces. Frames store origin, X axis and normal.
std::vector<TopoDS_Shape> sweep_sheets(
    SweepOptions options, const PamatShape* const* edges, size_t spine_count, size_t guide_count,
    const PamatShape* const* supports, const size_t* slots, size_t support_count,
    const std::vector<TopoDS_Shape>& profiles, const double* percentages, const double* frames);
