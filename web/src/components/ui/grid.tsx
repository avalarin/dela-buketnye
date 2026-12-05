import type { ReactNode } from 'react'

export function Grid({headers, rows, numeric = []}: {headers: string[]; numeric?: number[]; rows: {id: string | number; cells: ReactNode[]}[]}) {
  return <div className="table-scroll"><table>
    <thead><tr>{headers.map((label, i) => <th className={numeric.includes(i) ? 'numeric' : undefined} key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{rows.map(({id, cells}) => <tr key={id}>{cells.map((cell, i) => <td key={i} className={numeric.includes(i) ? 'numeric' : undefined}>{cell}</td>)}</tr>)}</tbody>
  </table>{rows.length === 0 && <p>Записей пока нет</p>}</div>
}
