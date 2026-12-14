use crate::protocol::{ThreadFamily, ThreadSize};
use std::sync::OnceLock;

// Only nominal size/pitch pairs are imported. Threadlib's fit-specific
// vertices would double-count the user's compensation.
pub(super) fn families() -> &'static [ThreadFamily] {
    static DATA: OnceLock<Vec<ThreadFamily>> = OnceLock::new();
    DATA.get_or_init(|| {
        let mut families = vec![];
        let mut add = |id: &str, name: &str, form: &str, source: &str, data: &str| {
            let sizes: Vec<ThreadSize> = serde_json::from_str(data).expect("built-in thread table");
            families.push(ThreadFamily {
                id: id.into(),
                name: name.into(),
                form: form.into(),
                source: if matches!(
                    id,
                    "metric" | "din" | "gb" | "unc" | "unf" | "unef" | "un" | "print45"
                ) {
                    format!(
                        "{}\n\n{}",
                        source,
                        include_str!("data/threadlib-LICENSE.txt")
                    )
                } else {
                    source.into()
                },
                sizes,
            })
        };
        let source = "threadlib • nominal sizes (BSD-3-Clause)";
        let metric = include_str!("data/metric.json");
        add("metric", "ISO metric", "v60", source, metric);
        add("unc", "UNC", "v60", source, include_str!("data/unc.json"));
        add("unf", "UNF", "v60", source, include_str!("data/unf.json"));
        add(
            "unef",
            "UNEF",
            "v60",
            source,
            include_str!("data/unef.json"),
        );
        add(
            "un",
            "Unified constant pitch",
            "v60",
            source,
            include_str!("data/un.json"),
        );
        add(
            "print45",
            "3D printing · 45°",
            "print45",
            "Matching pairs only",
            include_str!("data/print45.json"),
        );
        let approx = "Parametric profile • nominal dimensions only";
        add(
            "din",
            "DIN metric",
            "v60",
            "Shared ISO metric series",
            metric,
        );
        add(
            "gb",
            "GB/T metric",
            "v60",
            "Shared ISO metric series",
            metric,
        );
        add(
            "bsw",
            "British Standard Whitworth",
            "whitworth",
            approx,
            include_str!("data/bsw.json"),
        );
        add(
            "bsf",
            "British Standard Fine",
            "whitworth",
            approx,
            include_str!("data/bsf.json"),
        );
        for id in ["bspp", "bspt"] {
            add(
                id,
                &id.to_uppercase(),
                "whitworth",
                approx,
                include_str!("data/bsp.json"),
            )
        }
        for id in ["npt", "nptf"] {
            add(
                id,
                &id.to_uppercase(),
                "pipe60",
                approx,
                include_str!("data/npt.json"),
            )
        }
        add(
            "acme",
            "ACME",
            "acme",
            approx,
            include_str!("data/acme.json"),
        );
        add(
            "tr",
            "Metric trapezoidal · Tr",
            "tr",
            approx,
            include_str!("data/tr.json"),
        );
        for (id, name) in [
            ("square", "Square"),
            ("buttress", "Buttress"),
            ("ball", "Ball screw · circular"),
            ("gothic", "Ball screw · Gothic arch"),
        ] {
            add(id, name, id, approx, "[]")
        }
        families
    })
}
