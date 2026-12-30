mod expression;
use crate::{
    error::{CoreError, ErrorCode, Result},
    protocol::{
        AngleUnit, EvaluatedFormula, Formula, FormulaDimension, FormulaQuantity, FormulaUnit,
        LengthUnit, SceneUnits,
    },
};
pub(crate) use expression::{Expression, Instruction};

fn invalid(message: &str) -> CoreError {
    CoreError::new(ErrorCode::InvalidParameter, message)
}

impl From<crate::protocol::ScalarUnit> for FormulaUnit {
    fn from(unit: crate::protocol::ScalarUnit) -> Self { Self::Scalar(unit) }
}

impl From<LengthUnit> for FormulaUnit {
    fn from(unit: LengthUnit) -> Self {
        Self::Length(unit)
    }
}

impl From<AngleUnit> for FormulaUnit {
    fn from(unit: AngleUnit) -> Self {
        Self::Angle(unit)
    }
}

impl FormulaUnit {
    // Preserve exact units alongside dimension powers until additive inference.
    fn factors(self) -> [i32; 7] {
        let index = match self {
            Self::Length(LengthUnit::Mm) => 0,
            Self::Length(LengthUnit::Cm) => 1,
            Self::Length(LengthUnit::M) => 2,
            Self::Length(LengthUnit::In) => 3,
            Self::Length(LengthUnit::Ft) => 4,
            Self::Angle(AngleUnit::Deg) => 5,
            Self::Angle(AngleUnit::Rad) => 6,
            Self::Scalar(_) => return [0; 7],
        };
        let mut factors = [0; 7];
        factors[index] = 1;
        factors
    }

    pub(crate) fn dimension(self) -> FormulaDimension {
        match self {
            Self::Length(_) => FormulaDimension::Length,
            Self::Angle(_) => FormulaDimension::Angle,
            Self::Scalar(_) => FormulaDimension::Scalar,
        }
    }

    // The modeling kernel takes millimetres and the extrusion API takes degrees.
    pub(crate) fn scale(self) -> f64 {
        match self {
            Self::Length(LengthUnit::Mm) | Self::Angle(AngleUnit::Deg) => 1.,
            Self::Length(LengthUnit::Cm) => 10.,
            Self::Length(LengthUnit::M) => 1000.,
            Self::Length(LengthUnit::In) => 25.4,
            Self::Length(LengthUnit::Ft) => 304.8,
            Self::Angle(AngleUnit::Rad) => 1_f64.to_degrees(),
            Self::Scalar(_) => 1.,
        }
    }
}

impl SceneUnits {
    pub(crate) fn unit(self, dimension: FormulaDimension) -> FormulaUnit {
        match dimension {
            FormulaDimension::Length => self.length.into(),
            FormulaDimension::Angle => self.angle.into(),
            FormulaDimension::Scalar => FormulaUnit::Scalar(crate::protocol::ScalarUnit::Scalar),
        }
    }
}

impl FormulaDimension {
    /// Validate final modeling values in the kernel's millimetres/degrees.
    /// Constants and scalar intermediates remain unrestricted except for finiteness.
    pub(crate) fn validate_magnitude(self, value: f64, label: &str) -> Result<()> {
        if !value.is_finite() {
            return Err(invalid(&format!("{label} must be finite")));
        }
        let unit = match self {
            Self::Length => "mm",
            Self::Angle => "deg",
            Self::Scalar => return Ok(()),
        };
        const LIMIT: f64 = 100_000_000.;
        if value.abs() > LIMIT {
            return Err(invalid(&format!(
                "{label} is too large: {value:e} {unit}. Maximum magnitude: {LIMIT} {unit}."
            )));
        }
        Ok(())
    }

    pub(crate) fn powers(self) -> [i32; 2] {
        match self {
            Self::Length => [1, 0],
            Self::Angle => [0, 1],
            Self::Scalar => [0, 0],
        }
    }
}

pub(crate) struct FormulaEvaluator;

impl FormulaEvaluator {
    // Keep unit handling identical for numeric evaluation and symbolic sketch equations.
    pub(crate) fn expression_with<U: Copy + Into<FormulaUnit>>(
        input: &Formula<U>,
        scene_unit: U,
        resolve: &mut dyn FnMut(&str) -> Result<Quantity>,
    ) -> Result<(String, Expression, Option<U>)> {
        let unit = scene_unit.into();
        let dimension = unit.dimension();
        let (expression, saved_unit) = match input {
            Formula::Number(value) => {
                // Numeric API inputs have always used the kernel's length/angle units.
                let suffix = match dimension {
                    FormulaDimension::Length => "mm",
                    FormulaDimension::Angle => "deg",
                    FormulaDimension::Scalar => "",
                };
                (format!("{value} {suffix}"), None)
            }
            Formula::Expression(source) => (source.clone(), None),
            Formula::Evaluated(bound) => {
                if bound.dimension != dimension
                    || bound
                        .implicit_unit
                        .is_some_and(|u| u.into().dimension() != dimension)
                {
                    return Err(invalid("Stored formula has a different dimension"));
                }
                (bound.expression.clone(), bound.implicit_unit)
            }
        };
        let result = parse(&expression, resolve)?;
        let (compiled, implicit_unit) = if result.powers == [0, 0] {
            let implicit = saved_unit.unwrap_or(scene_unit);
            (result.expression.scale(implicit.into().scale()), Some(implicit))
        } else if result.powers == dimension.powers() {
            (result.expression, None)
        } else {
            return Err(invalid("Formula result has the wrong dimension"));
        };
        Ok((expression, compiled, implicit_unit))
    }

    pub(crate) fn evaluate_with<U: Copy + Into<FormulaUnit>>(
        input: &Formula<U>,
        scene_unit: U,
        resolve: &mut dyn FnMut(&str) -> Result<Quantity>,
    ) -> Result<EvaluatedFormula<U>> {
        let unit = scene_unit.into();
        let dimension = unit.dimension();
        let (expression, compiled, implicit_unit) = Self::expression_with(input, scene_unit, resolve)?;
        let base = compiled.evaluate(&[])?;
        let value = base / unit.scale();
        if !base.is_finite() || !value.is_finite() {
            return Err(invalid("Formula result must be finite"));
        }
        dimension.validate_magnitude(base, "Formula result")?;
        Ok(EvaluatedFormula {
            expression,
            dimension,
            implicit_unit,
            computed: FormulaQuantity {
                value,
                unit: scene_unit,
            },
            references: vec![],
        })
    }
}

impl<U: Copy + Into<FormulaUnit>> Formula<U> {
    pub(crate) fn resolve_in_scene(
        &mut self,
        scene: &crate::model::Scene,
        scene_unit: U,
    ) -> Result<f64> {
        if let Self::Number(value) = self {
            scene_unit.into().dimension().validate_magnitude(*value, "Value")?;
            return Ok(*value);
        }
        let evaluated = scene.evaluate_formula(self, scene_unit, None)?;
        let value = evaluated.computed.value * scene_unit.into().scale();
        *self = Self::Evaluated(evaluated);
        Ok(value)
    }
}

// The same expression tree feeds scalar evaluation and sketch equation solving.
pub(crate) struct Quantity {
    pub expression: Expression,
    pub powers: [i32; 2],
    // mm, cm, m, in, ft, deg, rad. None means mixed units.
    units: Option<[i32; 7]>,
}

impl Quantity {
    pub(crate) fn from_base(expression: Expression, unit: FormulaUnit) -> Self {
        Self {
            expression,
            powers: unit.dimension().powers(),
            units: Some(unit.factors()),
        }
    }

    // Addition, comparisons and branch selection require the same dimensions.
    // Infer a missing unit only if all explicit terms agree on the exact unit.
    fn align(terms: &mut [Self], mismatch: &str) -> Result<()> {
        let mut explicit = terms.iter().filter(|term| term.powers != [0, 0]);
        let Some(first) = explicit.next() else {
            return Ok(());
        };
        let powers = first.powers;
        let mut units = first.units;
        for term in explicit {
            if term.powers != powers {
                return Err(invalid(mismatch));
            }
            if units != term.units {
                units = None;
            }
        }
        if terms.iter().any(|term| term.powers == [0, 0]) {
            let factors = units.ok_or_else(|| {
                invalid("Unitless terms have ambiguous units; specify a unit explicitly")
            })?;
            let scale = [1_f64, 10., 1000., 25.4, 304.8, 1., 1_f64.to_degrees()]
                .iter()
                .zip(factors)
                .map(|(scale, power)| scale.powi(power))
                .product();
            for term in terms.iter_mut().filter(|term| term.powers == [0, 0]) {
                let value = std::mem::replace(&mut term.expression, Expression::number(0.));
                term.expression = value.scale(scale);
                term.powers = powers;
            }
        }
        for term in terms {
            term.units = units;
        }
        Ok(())
    }
}

enum Parsed {
    Quantity(Quantity),
    Condition(Expression),
}

impl Parsed {
    fn quantity(self) -> Result<Quantity> {
        match self {
            Self::Quantity(value) => Ok(value),
            Self::Condition(_) => Err(invalid("Expected a numeric expression, got a condition")),
        }
    }

    fn condition(self) -> Result<Expression> {
        match self {
            Self::Condition(value) => Ok(value),
            Self::Quantity(_) => Err(invalid("Expected a comparison in if condition")),
        }
    }
}

// A bare parameter named "not" still works as a comparison operand.
pub(crate) fn is_negation(rest: &str) -> bool {
    rest.starts_with('(')
        || rest.starts_with(char::is_whitespace)
            && rest.trim_start().starts_with(|c: char| {
                c.is_ascii_alphanumeric() || matches!(c, '_' | '(' | '.' | '+' | '-')
            })
}

pub(crate) fn parse(
    source: &str,
    resolve: &mut dyn FnMut(&str) -> Result<Quantity>,
) -> Result<Quantity> {
    Parser {
        rest: source,
        resolve,
    }
    .parse()
}

struct Parser<'a, 'b> {
    rest: &'a str,
    resolve: &'b mut dyn FnMut(&str) -> Result<Quantity>,
}

impl Parser<'_, '_> {
    fn parse(mut self) -> Result<Quantity> {
        let result = self.expression(5, 0)?.quantity()?;
        if !self.rest.trim().is_empty() {
            return Err(invalid("Unexpected text after formula"));
        }
        Ok(result)
    }

    fn peek(&mut self) -> Option<u8> {
        self.rest = self.rest.trim_start();
        self.rest.as_bytes().first().copied()
    }

    fn expect(&mut self, token: u8, message: &str) -> Result<()> {
        if self.peek() != Some(token) {
            return Err(invalid(message));
        }
        self.rest = &self.rest[1..];
        Ok(())
    }

    fn conditional(&mut self, depth: usize) -> Result<Quantity> {
        self.expect(b'(', "Expected '(' after if")?;
        let condition = self.expression(0, depth)?.condition()?;
        self.expect(b',', "Expected ',' after if condition")?;
        let yes = self.expression(5, depth)?.quantity()?;
        self.expect(b',', "Expected ',' before false branch")?;
        let no = self.expression(5, depth)?.quantity()?;
        self.expect(b')', "Expected ')' after false branch")?;
        let mut branches = [yes, no];
        Quantity::align(&mut branches, "If branches have incompatible units")?;
        let [mut yes, no] = branches;
        yes.expression = condition.select(yes.expression, no.expression);
        Ok(yes)
    }

    // Arithmetic starts at precedence 5. Only an if condition accepts lower
    // precedences, including within parenthesized logical groups.
    fn expression(&mut self, minimum: u8, depth: usize) -> Result<Parsed> {
        if depth > 64 {
            return Err(invalid("Too many nested parentheses"));
        }
        self.peek();
        let mut left =
            if minimum <= 3 && self.rest.starts_with("not") && is_negation(&self.rest[3..]) {
                self.rest = &self.rest[3..];
                let value = self.expression(3, depth + 1)?.condition()?;
                Parsed::Condition(value.select(Expression::number(0.), Expression::number(1.)))
            } else {
                self.operand(depth, minimum <= 3)?
            };
        while let Some(first) = self.peek() {
            let (precedence, len, op) = match first {
                b'o' if self.keyword("or") => (1, 2, 0),
                b'a' if self.keyword("and") => (2, 3, 0),
                b'=' if self.rest.starts_with("==") => (4, 2, 12),
                b'!' if self.rest.starts_with("!=") => (4, 2, 13),
                b'<' if self.rest.starts_with("<=") => (4, 2, 15),
                b'>' if self.rest.starts_with(">=") => (4, 2, 17),
                b'<' => (4, 1, 14),
                b'>' => (4, 1, 16),
                b'+' | b'-' => (5, 1, 0),
                b'*' | b'/' => (6, 1, 0),
                _ => break,
            };
            if precedence < minimum {
                break;
            }
            self.rest = &self.rest[len..];
            let right = self.expression(precedence + 1, depth)?;
            left = if precedence == 5 {
                self.sum(left, first, right, depth)?
            } else {
                Self::combine(left, first, op, right)?
            };
        }
        Ok(left)
    }

    fn sum(&mut self, left: Parsed, first: u8, right: Parsed, depth: usize) -> Result<Parsed> {
        // Inspect the complete sum before assigning units.
        let mut terms = vec![left.quantity()?, right.quantity()?];
        let mut signs = vec![first];
        while let Some(sign @ (b'+' | b'-')) = self.peek() {
            self.rest = &self.rest[1..];
            signs.push(sign);
            terms.push(self.expression(6, depth)?.quantity()?);
        }
        Quantity::align(
            &mut terms,
            "Addition and subtraction have incompatible units",
        )?;
        let mut terms = terms.into_iter();
        let mut sum = terms.next().unwrap();
        for (sign, term) in signs.into_iter().zip(terms) {
            sum.expression = if sign == b'+' {
                sum.expression.add(term.expression)
            } else {
                sum.expression.sub(term.expression)
            };
        }
        Ok(Parsed::Quantity(sum))
    }

    // Keep tree construction outside the recursive parser's stack frames.
    fn combine(left: Parsed, first: u8, op: u32, right: Parsed) -> Result<Parsed> {
        Ok(match first {
            b'o' => Parsed::Condition(
                left.condition()?
                    .select(Expression::number(1.), right.condition()?),
            ),
            b'a' => Parsed::Condition(
                left.condition()?
                    .select(right.condition()?, Expression::number(0.)),
            ),
            b'=' | b'!' | b'<' | b'>' => {
                let mut pair = [left.quantity()?, right.quantity()?];
                Quantity::align(&mut pair, "Comparison has incompatible units")?;
                let [a, b] = pair;
                Parsed::Condition(Expression::Binary(
                    op,
                    Box::new(a.expression),
                    Box::new(b.expression),
                ))
            }
            _ => {
                let (mut a, b) = (left.quantity()?, right.quantity()?);
                if first == b'*' {
                    a.expression = a.expression.mul(b.expression);
                    a.powers = std::array::from_fn(|i| a.powers[i] + b.powers[i]);
                    a.units = a
                        .units
                        .zip(b.units)
                        .map(|(x, y)| std::array::from_fn(|i| x[i] + y[i]));
                } else {
                    a.expression = a.expression.div(b.expression);
                    a.powers = std::array::from_fn(|i| a.powers[i] - b.powers[i]);
                    a.units = a
                        .units
                        .zip(b.units)
                        .map(|(x, y)| std::array::from_fn(|i| x[i] - y[i]));
                }
                if a.powers == [0, 0] {
                    a.units = Some([0; 7]);
                }
                Parsed::Quantity(a)
            }
        })
    }

    fn keyword(&self, word: &str) -> bool {
        self.rest
            .strip_prefix(word)
            .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
    }

    fn operand(&mut self, depth: usize, logical: bool) -> Result<Parsed> {
        let signed = matches!(self.peek(), Some(b'+' | b'-'));
        let mut sign = 1.;
        while let Some(op @ (b'+' | b'-')) = self.peek() {
            if op == b'-' {
                sign = -sign;
            }
            self.rest = &self.rest[1..];
        }
        let mut quantity = if self.peek() == Some(b'(') {
            self.rest = &self.rest[1..];
            let inside = self.expression(if logical && !signed { 0 } else { 5 }, depth + 1)?;
            self.expect(b')', "Expected a closing parenthesis")?;
            match inside {
                Parsed::Quantity(value) => value,
                condition => return Ok(condition),
            }
        } else if self
            .peek()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == b'_')
        {
            let mut brackets = 0;
            let mut end = 0;
            for (index, c) in self.rest.char_indices() {
                if c == '[' {
                    brackets += 1;
                }
                if c == ']' {
                    brackets -= 1;
                }
                if brackets < 0 {
                    return Err(invalid("Unexpected closing reference bracket"));
                }
                if brackets == 0 && !(c.is_alphanumeric() || matches!(c, '_' | '.' | ']')) {
                    break;
                }
                end = index + c.len_utf8();
            }
            if brackets != 0 {
                return Err(invalid("Unclosed reference bracket"));
            }
            let (name, rest) = self.rest.split_at(end);
            self.rest = rest;
            if name == "if" && self.peek() == Some(b'(') {
                self.conditional(depth + 1)?
            } else {
                (self.resolve)(name)?
            }
        } else {
            Quantity {
                expression: Expression::number(self.number()?),
                powers: [0, 0],
                units: Some([0; 7]),
            }
        };
        if sign < 0. {
            quantity.expression = quantity.expression.neg();
        }
        if self.peek().is_some_and(|b| b.is_ascii_alphabetic()) {
            let end = self
                .rest
                .bytes()
                .take_while(u8::is_ascii_alphabetic)
                .count();
            let (symbol, rest) = self.rest.split_at(end);
            let unit: FormulaUnit = match symbol {
                "and" | "or" => return Ok(Parsed::Quantity(quantity)),
                "mm" => LengthUnit::Mm.into(),
                "cm" => LengthUnit::Cm.into(),
                "m" => LengthUnit::M.into(),
                "in" => LengthUnit::In.into(),
                "ft" => LengthUnit::Ft.into(),
                "deg" => AngleUnit::Deg.into(),
                "rad" => AngleUnit::Rad.into(),
                _ => return Err(invalid("Unknown formula unit")),
            };
            self.rest = rest;
            let powers = unit.dimension().powers();
            quantity.powers = std::array::from_fn(|i| quantity.powers[i] + powers[i]);
            quantity.expression = quantity.expression.scale(unit.scale());
            quantity.units = quantity
                .units
                .map(|factors| std::array::from_fn(|i| factors[i] + unit.factors()[i]));
        }
        Ok(Parsed::Quantity(quantity))
    }

    fn number(&mut self) -> Result<f64> {
        let bytes = self.rest.as_bytes();
        let mut end = bytes
            .iter()
            .take_while(|b| b.is_ascii_digit() || **b == b'.')
            .count();
        if matches!(bytes.get(end), Some(b'e' | b'E')) {
            end += 1;
            if matches!(bytes.get(end), Some(b'+' | b'-')) {
                end += 1;
            }
            end += bytes[end..]
                .iter()
                .take_while(|b| b.is_ascii_digit())
                .count();
        }
        let (token, rest) = self.rest.split_at(end);
        self.rest = rest;
        token
            .parse()
            .map_err(|_| invalid("Expected a number in the formula"))
    }
}

impl crate::model::Scene {
    pub(crate) fn evaluate_formula<U: Copy + Into<FormulaUnit>>(
        &self,
        input: &Formula<U>,
        unit: U,
        sketch: Option<&crate::protocol::SketchRef>,
    ) -> Result<EvaluatedFormula<U>> {
        let local = sketch.map(|r| {
            self.sketches.get(&r.id).filter(|_| r.scene_id == self.data.id)
                .ok_or_else(|| invalid("Formula sketch does not exist in this scene"))
        }).transpose()?;
        let saved = match input {
            Formula::Evaluated(e) => e.references.as_slice(),
            _ => &[],
        };
        let mut references = vec![];
        let mut result = FormulaEvaluator::evaluate_with(input, unit, &mut |symbol| {
            let bound = saved.iter().find(|r| r.symbol() == symbol).map(|r| r.reference());
            if bound.is_none() && self.parameters.values().any(|p| p.name == symbol)
                && local.map_or_else(
                    || self.sketches.values().any(|s| !s.data.completed && s.formula_dimension(symbol).is_some()),
                    |s| s.formula_dimension(symbol).is_some()) {
                return Err(invalid(&format!("Ambiguous name {symbol}: both a parameter and a local dimension; use an explicit dimension reference or rename the parameter")));
            }
            if matches!(bound, Some(crate::protocol::FormulaValueRef::Parameter(_))) || bound.is_none() && (symbol.starts_with("parameters[") || self.parameters.values().any(|p| p.name == symbol)) {
                let parameter = match &bound {
                    Some(crate::protocol::FormulaValueRef::Parameter(r)) if r.scene_id == self.data.id => self.parameters.get(&r.parameter_id),
                    None => self.parameters.values().find(|p| p.name == symbol || format!("parameters[{}]",p.name) == symbol),
                    _ => None,
                }.ok_or_else(|| invalid(&format!("Unknown document parameter {symbol}")))?;
                references.push(crate::protocol::FormulaReference::Parameter {symbol:symbol.into(),parameter:crate::protocol::ParameterRef {scene_id:self.data.id.clone(),parameter_id:parameter.id.clone()}});
                return Ok(Quantity::from_base(Expression::number(parameter.computed.value * parameter.unit.scale()), parameter.unit));
            }
            let found = if let Some(crate::protocol::FormulaValueRef::Dimension(r)) = &bound {
                self.sketches.get(&r.sketch_id).filter(|_| r.scene_id == self.data.id)
                    .and_then(|s| s.dimensions.get(&r.id).map(|d| (s,d)))
            } else {
                local.and_then(|s| s.formula_dimension(symbol).map(|d| (s,d))).or_else(|| self.sketches.values().find_map(|s| s.dimensions.values().find(|d| {
                    std::iter::once(s.data.id.as_str()).chain(s.data.name.as_deref()).any(|sketch| {
                        std::iter::once(d.id.as_str()).chain(d.parameters.name.as_deref()).any(|dimension| format!("sketches[{sketch}]dimension[{dimension}]") == symbol)
                    }) || format!("{}{}",s.data.id,d.id) == symbol
                }).map(|d| (s,d))))
            }.ok_or_else(|| invalid(&format!("Unknown document dimension {symbol}")))?;
            references.push(crate::protocol::FormulaReference::Dimension {symbol:symbol.into(),dimension:found.0.entity_ref(&found.1.id)});
            let quantity = &found.1.computed;
            Ok(Quantity::from_base(Expression::number(quantity.value * quantity.unit.scale()), quantity.unit))
        })?;
        result.references = references;
        Ok(result)
    }
}

impl crate::sketch::Sketch {
    pub(crate) fn formula_dimension(&self, symbol: &str) -> Option<&crate::protocol::SketchDimension> {
        self.dimensions.values().find(|d| {
            symbol == d.id || d.parameters.name.as_deref().is_some_and(|name| {
                symbol == name || symbol == format!("dimension[{name}]")
            }) || std::iter::once(self.data.id.as_str()).chain(self.data.name.as_deref()).any(|sketch| {
                std::iter::once(d.id.as_str()).chain(d.parameters.name.as_deref()).any(|dimension| {
                    symbol == format!("sketches[{sketch}]dimension[{dimension}]")
                })
            }) || symbol == format!("{}{}", self.data.id, d.id)
        })
    }
}
