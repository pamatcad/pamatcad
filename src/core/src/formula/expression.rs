use crate::error::{CoreError, ErrorCode, Result};

#[derive(Debug, Clone)]
pub(crate) enum Expression {
    Constant(f64),
    Variable(usize),
    Unary(u32, Box<Self>),
    Binary(u32, Box<Self>, Box<Self>),
    If(Box<Self>, Box<Self>, Box<Self>),
}

#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct Instruction {
    pub op: u32,
    pub index: u32,
    pub value: f64,
}

impl Expression {
    pub fn select(self, yes: Self, no: Self) -> Self {
        Self::If(Box::new(self), Box::new(yes), Box::new(no))
    }
    pub fn number(value: f64) -> Self {
        Self::Constant(value)
    }
    pub fn variable(index: usize) -> Self {
        Self::Variable(index)
    }
    pub fn add(self, other: Self) -> Self {
        Self::Binary(2, Box::new(self), Box::new(other))
    }
    pub fn sub(self, other: Self) -> Self {
        Self::Binary(3, Box::new(self), Box::new(other))
    }
    pub fn mul(self, other: Self) -> Self {
        Self::Binary(4, Box::new(self), Box::new(other))
    }
    pub fn div(self, other: Self) -> Self {
        Self::Binary(5, Box::new(self), Box::new(other))
    }
    pub fn sqrt(self) -> Self {
        Self::Unary(6, Box::new(self))
    }
    pub fn sin(self) -> Self {
        Self::Unary(7, Box::new(self))
    }
    pub fn cos(self) -> Self {
        Self::Unary(8, Box::new(self))
    }
    pub fn neg(self) -> Self {
        Self::Unary(9, Box::new(self))
    }
    pub fn atan2(self, other: Self) -> Self {
        Self::Binary(10, Box::new(self), Box::new(other))
    }
    pub fn abs(self) -> Self {
        Self::Unary(11, Box::new(self))
    }
    pub fn square(self) -> Self {
        self.clone().mul(self)
    }
    pub fn scale(self, scale: f64) -> Self {
        self.mul(Self::number(scale))
    }
    pub fn evaluate(&self, values: &[f64]) -> Result<f64> {
        let value = match self {
            Self::Constant(value) => *value,
            Self::If(condition, yes, no) => {
                return if condition.evaluate(values)? != 0. {
                    yes.evaluate(values)
                } else {
                    no.evaluate(values)
                };
            }
            Self::Variable(index) => *values.get(*index).ok_or_else(|| {
                CoreError::new(ErrorCode::InvalidParameter, "Unresolved formula variable")
            })?,
            Self::Unary(op, value) => {
                let value = value.evaluate(values)?;
                match op {
                    6 => value.sqrt(),
                    7 => value.sin(),
                    8 => value.cos(),
                    9 => -value,
                    11 => value.abs(),
                    _ => unreachable!(),
                }
            }
            Self::Binary(op, a, b) => {
                let a = a.evaluate(values)?;
                let b = b.evaluate(values)?;
                match op {
                    2 => a + b,
                    3 => a - b,
                    4 => a * b,
                    5 => {
                        if b == 0. {
                            return Err(CoreError::new(
                                ErrorCode::InvalidParameter,
                                "Division by zero",
                            ));
                        }
                        a / b
                    }
                    10 => a.atan2(b),
                    12 => (a == b) as u8 as f64,
                    13 => (a != b) as u8 as f64,
                    14 => (a < b) as u8 as f64,
                    15 => (a <= b) as u8 as f64,
                    16 => (a > b) as u8 as f64,
                    17 => (a >= b) as u8 as f64,
                    _ => unreachable!(),
                }
            }
        };
        if value.is_finite() {
            Ok(value)
        } else {
            Err(CoreError::new(
                ErrorCode::InvalidParameter,
                "Formula result must be finite",
            ))
        }
    }
    // Record only predicates reached on this path. Leave all arithmetic in
    // the selected arms symbolic so PlaneGCS still differentiates it.
    pub fn resolve_branches<'a>(
        &'a self,
        values: &[f64],
        choices: &mut Vec<(&'a Self, bool)>,
    ) -> Result<Self> {
        Ok(match self {
            Self::If(condition, yes, no) => {
                let selected = condition.evaluate(values)? != 0.;
                choices.push((condition, selected));
                let branch = if selected { yes } else { no };
                branch.resolve_branches(values, choices)?
            }
            Self::Unary(op, a) => Self::Unary(*op, Box::new(a.resolve_branches(values, choices)?)),
            Self::Binary(op, a, b) => Self::Binary(
                *op,
                Box::new(a.resolve_branches(values, choices)?),
                Box::new(b.resolve_branches(values, choices)?),
            ),
            Self::Constant(_) | Self::Variable(_) => self.clone(),
        })
    }

    /// Emit the equation and report whether it contains conditional jumps.
    pub fn instructions(&self, output: &mut Vec<Instruction>) -> bool {
        let mut conditional = false;
        let instruction = match self {
            Self::If(condition, yes, no) => {
                // Relative jumps stay valid when equations move between solver components.
                condition.instructions(output);
                let branch = output.len();
                output.push(Instruction {
                    op: 18,
                    index: 0,
                    value: 0.,
                });
                yes.instructions(output);
                let jump = output.len();
                output.push(Instruction {
                    op: 19,
                    index: 0,
                    value: 0.,
                });
                output[branch].index = (jump - branch) as u32;
                no.instructions(output);
                output[jump].index = (output.len() - jump - 1) as u32;
                return true;
            }
            Self::Constant(value) => Instruction {
                op: 0,
                index: 0,
                value: *value,
            },
            Self::Variable(index) => Instruction {
                op: 1,
                index: *index as u32,
                value: 0.,
            },
            Self::Unary(op, a) => {
                conditional = a.instructions(output);
                Instruction {
                    op: *op,
                    index: 0,
                    value: 0.,
                }
            }
            Self::Binary(op, a, b) => {
                conditional = a.instructions(output);
                conditional |= b.instructions(output);
                Instruction {
                    op: *op,
                    index: 0,
                    value: 0.,
                }
            }
        };
        output.push(instruction);
        conditional
    }
}
