import type { ReactNode } from 'react'

export function Grid({headers, rows}: {headers: string[]; rows: {id: string | number; cells: ReactNode[]}[]}) {
  return <div className="table-scroll"><table>
    <thead><tr>{headers.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{rows.map(({id, cells}) => <tr key={id}>{cells.map((cell, i) => <td key={i}>{cell}</td>)}</tr>)}</tbody>
  </table>{rows.length === 0 && <p>Записей пока нет</p>}</div>
}
