// Added by PamatCAD on 2026-12-05 to bound OCCT sweep validation work.
#pragma once
#include <atomic>
#include <cstddef>
#include <stdexcept>

namespace pamat {
// The launcher joins its workers before the owning scope exits. Only jobs
// dispatched by this validation inherit its counter, including nested jobs.
class SweepValidationBudget {
    inline static thread_local SweepValidationBudget* active=nullptr;
    SweepValidationBudget* previous=active;
    const std::size_t limit;
    std::atomic<std::size_t> used{0};
public:
    explicit SweepValidationBudget(std::size_t work=200'000'000):limit(work){active=this;}
    ~SweepValidationBudget(){active=previous;}
    SweepValidationBudget(const SweepValidationBudget&)=delete;
    SweepValidationBudget& operator=(const SweepValidationBudget&)=delete;
    static SweepValidationBudget* Current(){return active;}
    class Worker {
        SweepValidationBudget* saved=active;
    public:
        explicit Worker(SweepValidationBudget* owner){active=owner;}
        ~Worker(){active=saved;}
    };
    // OCCT may translate worker exceptions into its own diagnostics. Check
    // again after the join so an interrupted check can never validate a solid.
    void Verify() const {
        if(used.load(std::memory_order_relaxed)>limit)
            throw std::runtime_error("Sweep validation could not finish within its work limit; simplify the profile or path");
    }
    static void Check(){
        if(active && active->used.fetch_add(1,std::memory_order_relaxed)>=active->limit)
            active->Verify();
    }
};
}
