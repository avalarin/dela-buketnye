import type {Product} from './stock'
import rose from './assets/rose.webp?no-inline'
import chrysanthemum from './assets/chrysanthemum.webp?no-inline'
import eustoma from './assets/eustoma.webp?no-inline'
import tulip from './assets/tulip.webp?no-inline'
import eucalyptus from './assets/eucalyptus.webp?no-inline'

const flowerPhotos = [
  [/роз[аы]|rose/i, rose],
  [/хризантем|chrysanthemum/i, chrysanthemum],
  [/эустом|лизиантус|eustoma|lisianthus/i, eustoma],
  [/тюльпан|tulip/i, tulip],
  [/эвкалипт|eucalyptus/i, eucalyptus],
] as const

export function ItemName({name, photo}: {name: string; photo?: string}) {
  return <span className="item-name">
    <span className="thumbnail" aria-hidden="true">{photo &&
      <img src={photo} alt="" width="36" height="36" onError={event => {event.currentTarget.hidden = true}} />}</span>
    <span>{name}</span>
  </span>
}

export const catalogPhotoURL = (key: string) => '/product-images/' + encodeURIComponent(key) + '.webp'

export function ProductName({name, category, product}: {
  name: string; category: string; product?: Pick<Product, 'id' | 'photo_key' | 'photo_revision'>
}) {
  const photo = product?.photo_revision ? '/api/products/' + product.id + '/photo?v=' + product.photo_revision
    : product?.photo_key ? catalogPhotoURL(product.photo_key)
    : category === 'flower' ? flowerPhotos.find(([pattern]) => pattern.test(name))?.[1] : undefined
  return <ItemName key={photo} name={name} photo={photo} />
}
