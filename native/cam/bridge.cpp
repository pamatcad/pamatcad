#include <chrono>
#include <string>
#include <clipper2/clipper.h>
#include "quickjs.h"

using Clock = std::chrono::steady_clock;
static int expired(JSContext*, void* deadline) {
    return Clock::now() >= *static_cast<Clock::time_point*>(deadline);
}

// No quickjs-libc, module loader, bytecode, or application bindings.
extern "C" int cam_post(const char* source, size_t n, void* out,
                         void (*write)(void*, const char*, size_t)) {
    JSRuntime* rt = JS_NewRuntime();
    if (!rt) return 0;
    auto deadline = Clock::now() + std::chrono::seconds(2);
    JS_SetMemoryLimit(rt, 64 << 20);
    JS_SetMaxStackSize(rt, 256 << 10);
    JS_SetInterruptHandler(rt, expired, &deadline);
    JSContext* ctx = JS_NewContext(rt);
    int ok = 0;
    if (ctx) {
        JSValue result = JS_Eval(ctx, source, n, "post.js", JS_EVAL_TYPE_GLOBAL);
        bool failed = JS_IsException(result);
        if (failed) result = JS_GetException(ctx);
        size_t len = 0;
        const char* text = JS_ToCStringLen(ctx, &len, result);
        if (text && len <= (16 << 20)) {
            write(out, text, len);
            ok = !failed;
        }
        if (text) JS_FreeCString(ctx, text);
        JS_FreeValue(ctx, result);
        JS_FreeContext(ctx);
    }
    JS_FreeRuntime(rt);
    return ok;
}

using namespace Clipper2Lib;
// Packed XY pairs followed by the next path. Return one copied path at a time.
extern "C" int cam_polygons(int op, double delta, const double* xy, const size_t* sizes,
        size_t count, size_t split, void* out, void (*emit)(void*,const double*,size_t)) {
    try {
        PathsD a, b, result;
        for (size_t i=0; i<count; ++i) {
            PathD path;
            for (size_t j=0; j<sizes[i]; ++j, xy+=2) path.emplace_back(xy[0],xy[1]);
            (i<split ? a : b).push_back(std::move(path));
        }
        switch (op) {
        case 0: result = InflatePaths(a,delta,JoinType::Round,EndType::Polygon,2,5,0.005); break;
        case 1: result = Union(a,FillRule::EvenOdd,5); break;
        case 2: result = Difference(a,b,FillRule::NonZero,5); break;
        case 3: result = Intersect(a,b,FillRule::NonZero,5); break;
        case 4: result = InflatePaths(a,delta,JoinType::Round,EndType::Round,2,5,0.005); break;
        case 5: result = Union(a,FillRule::NonZero,5); break;
        case 6: {
            ClipperD clipper(5);
            clipper.AddOpenSubject(a);
            clipper.AddClip(b);
            PathsD closed;
            if (!clipper.Execute(ClipType::Intersection, FillRule::NonZero, closed, result)) return 0;
            break;
        }
        default: return 0;
        }
        for (const auto& path : result) {
            std::vector<double> data;
            for (auto p : path) { data.push_back(p.x); data.push_back(p.y); }
            if (path.size()>=(op==6 ? 2 : 3)) emit(out,data.data(),path.size());
        }
        return 1;
    } catch (...) { return 0; }
}
