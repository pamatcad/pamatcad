#pragma once
#include "bridge_internal.hxx"
#include <algorithm>
#include <exception>
#ifndef __EMSCRIPTEN__
#include <OSD_ThreadPool.hxx>
#endif

namespace pamat {
// A range owns its mutable OCCT state. Rethrow the earliest failure on
// the engine thread, preserving the serial error type and input order.
template<class Work>
void parallel_ranges(size_t count,size_t grain,const Work& work){
#ifndef __EMSCRIPTEN__
    if(count>=2*grain && pamat::parallel_enabled()){
        auto& pool=*OSD_ThreadPool::DefaultPool();
        const int ranges=int(std::min<size_t>(count/grain,pool.NbDefaultThreadsToLaunch()));
        OSD_ThreadPool::Launcher launcher(pool,ranges);
        std::vector<std::exception_ptr> failures(ranges);
        launcher.Perform(0,ranges,[&](int,int i){
            try { work(count*i/ranges,count*(i+1)/ranges); }
            catch(...) { failures[i]=std::current_exception(); }
        });
        for(const auto& failure:failures)if(failure)std::rethrow_exception(failure);
        return;
    }
#endif
    work(0,count);
}
} // namespace pamat
