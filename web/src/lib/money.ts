export const money = (value: number) => new Intl.NumberFormat('ru', {maximumFractionDigits: 2}).format(value / 100) + ' ₸'
