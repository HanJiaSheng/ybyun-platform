const SAFE_EXPRESSION = /^[\d\s+\-*/%().]+$/;

function assertSafeExpression(expression) {
  if (typeof expression !== 'string' || !expression.trim()) {
    throw new Error('calculator expression is required');
  }
  if (!SAFE_EXPRESSION.test(expression)) {
    throw new Error('calculator expression contains unsupported characters');
  }
  if (/\/\s*0(?:\.0+)?(?:\D|$)/.test(expression)) {
    throw new Error('calculator expression divides by zero');
  }
}

export const calculatorTool = {
  name: 'calculator',
  description: 'Evaluate a basic arithmetic expression.',
  riskLevel: 'L0',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      expression: {
        type: 'string',
        description: 'Arithmetic expression using numbers and + - * / % ( ).',
      },
    },
    required: ['expression'],
  },
  async execute(args = {}) {
    const { expression } = args;
    assertSafeExpression(expression);
    // The regex gate above admits only arithmetic syntax.
    const value = Function(`"use strict"; return (${expression});`)();
    if (!Number.isFinite(value)) {
      throw new Error('calculator result is not finite');
    }
    return { expression, value };
  },
};
