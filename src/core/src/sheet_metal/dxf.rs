use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::fmt::Write;

pub(crate) fn export(scene: &Scene, input: SheetExport) -> Result<EncodedFile> {
    let pattern = flat(scene, &input.body)?;
    let scale = if input.inches.unwrap_or(false) {
        1. / 25.4
    } else {
        1.
    };
    let units = if input.inches.unwrap_or(false) { 1 } else { 4 };
    let mut data=format!("0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n9\n$INSUNITS\n70\n{units}\n0\nENDSEC\n0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n4\n");
    for (name, color) in [
        ("CUT_OUTER", 7),
        ("CUT_INNER", 3),
        ("BEND_UP", 5),
        ("BEND_DOWN", 1),
    ] {
        writeln!(
            data,
            "0\nLAYER\n2\n{name}\n70\n0\n62\n{color}\n6\nCONTINUOUS"
        )
        .unwrap();
    }
    data.push_str("0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n");
    let mut line = |layer: &str, [x, y]: [f64; 2], [xx, yy]: [f64; 2]| {
        if (x - xx).hypot(y - yy) > 1e-8 {
            writeln!(
                data,
                "0\nLINE\n8\n{layer}\n10\n{:.10}\n20\n{:.10}\n11\n{:.10}\n21\n{:.10}",
                x * scale,
                y * scale,
                xx * scale,
                yy * scale
            )
            .unwrap();
        }
    };
    for (i, points) in pattern.contours.iter().enumerate() {
        if points.len() < 3 {
            return Err(invalid("Invalid flat contour"));
        }
        for (&a, &b) in points.iter().zip(points.iter().cycle().skip(1)) {
            line(
                if i == 0 && !pattern.circular_outline {
                    "CUT_OUTER"
                } else {
                    "CUT_INNER"
                },
                a,
                b,
            );
        }
    }
    if input.bend_lines.unwrap_or(false) {
        for b in pattern.bends {
            line(
                if b.angle > 0. { "BEND_UP" } else { "BEND_DOWN" },
                b.start,
                b.end,
            );
        }
    }
    for (i, [x, y, r]) in pattern.circles.into_iter().enumerate() {
        let layer = if i == 0 && pattern.circular_outline {
            "CUT_OUTER"
        } else {
            "CUT_INNER"
        };
        writeln!(
            data,
            "0\nCIRCLE\n8\n{layer}\n10\n{:.10}\n20\n{:.10}\n40\n{:.10}",
            x * scale,
            y * scale,
            r * scale
        )
        .unwrap();
    }
    data.push_str("0\nENDSEC\n0\nEOF\n");
    Ok(EncodedFile {
        media_type: "image/vnd.dxf".into(),
        base64: STANDARD.encode(data),
    })
}
