// Added by PamatCAD on 2026-12-05 to bound OCCT sweep validation work.
#pragma once
#include <cstddef>
#include <stdexcept>

namespace pamat {
// Enabled only while Sweep validates a shape, on the calling thread. Count work
// instead of wall time so native/WASM and repeated evaluations agree. A standard
// C++ exception escapes OCCT's Standard_Failure recovery: incomplete validation
// must never be treated as a successful intersection check.
class SweepValidationBudget {
    inline static thread_local SweepValidationBudget* active=nullptr;
    SweepValidationBudget* previous=active;
    std::size_t remaining;
public:
    explicit SweepValidationBudget(std::size_t work=200'000'000):remaining(work){active=this;}
    ~SweepValidationBudget(){active=previous;}
    SweepValidationBudget(const SweepValidationBudget&)=delete;
    SweepValidationBudget& operator=(const SweepValidationBudget&)=delete;
    static void Check(){
        if(!active)return;
        if(!active->remaining)throw std::runtime_error("Sweep validation could not finish within its work limit; simplify the profile or path");
        --active->remaining;
    }
};
}
