import { test, before, beforeEach, after } from 'node:test'
import { readFileSync } from 'node:fs'
import { initializeTestEnvironment, assertFails as no, assertSucceeds as yes } from '@firebase/rules-unit-testing'
import { doc, setDoc, getDoc, getDocs, collection, updateDoc, deleteDoc, setLogLevel } from 'firebase/firestore'

setLogLevel('silent')
let env
const user = (id, extra) => env.authenticatedContext(id, { email: `${id}@example.com`, email_verified: true, name: id,
  firebase: { sign_in_provider: 'google.com' }, ...extra }).firestore()
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
const weekday = n => new Date(day(n)).getUTCDay()
let DAY = 7; while (weekday(DAY) === 6) DAY++
let SAT = 7; while (weekday(SAT) !== 6) SAT++
const booking = (id, item = 'עגלת המחשבים') => ({ uid: id, name: id, item, notes: '' })
const slot = (parts, group, key, n = DAY) => ({ date: day(n), cart: {}, items: {}, extra: {}, change: { group, key }, ...parts })
const at = (db, n = DAY, i = 0) => doc(db, 'slots', `${day(n)}_${i}`)
const cart = (id, n) => slot({ cart: { cart: booking(id) } }, 'cart', 'cart', n)
const seed = fn => env.withSecurityRulesDisabled(c => fn(c.firestore()))

before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-rules', firestore: { rules: readFileSync('tests/firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } }) })
after(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    const pc = { number: '1', name: 'PC', location: '', status: 'active', inCart: true, notes: '' }
    await setDoc(doc(db, 'computers', 'in'), pc)
    await setDoc(doc(db, 'computers', 'out'), { ...pc, inCart: false })
    await setDoc(doc(db, 'computers', 'broken'), { ...pc, status: 'not-usable' })
  })
})

test('anonymous, unverified and non-Google logins see nothing', async () => {
  for (const db of [env.unauthenticatedContext().firestore(), user('ann', { email_verified: false }),
    user('boss', { firebase: { sign_in_provider: 'password' } })]) {
    await no(getDocs(collection(db, 'slots'))); await no(getDocs(collection(db, 'computers')))
    await no(setDoc(at(db), cart('ann')))
  }
})
test('anyone with a Google account can book, but only the admin manages', async () => {
  const ann = user('ann'), boss = user('boss'), pc = db => doc(db, 'computers', 'in')
  await yes(getDocs(collection(ann, 'slots'))); await yes(setDoc(at(ann), cart('ann')))
  await no(getDoc(doc(ann, 'admin', 'check'))); await yes(getDoc(doc(boss, 'admin', 'check')))
  await no(updateDoc(pc(ann), { status: 'maintenance' })); await no(deleteDoc(pc(ann)))
  await no(setDoc(doc(ann, 'other', 'x'), { a: 1 }))
  await no(updateDoc(pc(boss), { status: 'nonsense' })); await yes(updateDoc(pc(boss), { status: 'maintenance' }))
})
test('a lesson cannot be double booked or overwritten', async () => {
  await yes(setDoc(at(user('ann')), cart('ann')))
  const bob = user('bob')
  await no(setDoc(at(bob), cart('bob')))
  await no(setDoc(at(bob), slot({ items: { in: booking('bob', 'PC') } }, 'items', 'in')))
  await no(setDoc(at(bob), slot({ cart: { cart: booking('ann') }, items: { in: booking('bob', 'PC') } }, 'items', 'in')))
  await yes(setDoc(at(bob), slot({ cart: { cart: booking('ann') }, extra: { out: booking('bob', 'PC') } }, 'extra', 'out')))
})
test('single computers block the cart, and must be usable', async () => {
  const ann = user('ann'), bob = user('bob'), one = { in: booking('ann', 'PC') }
  await no(setDoc(at(ann), slot({ items: { broken: booking('ann', 'PC') } }, 'items', 'broken')))
  await no(setDoc(at(ann), slot({ items: { ghost: booking('ann', 'PC') } }, 'items', 'ghost')))
  await no(setDoc(at(ann), slot({ extra: one }, 'extra', 'in')))
  await yes(setDoc(at(ann), slot({ items: one }, 'items', 'in')))
  await no(setDoc(at(bob), slot({ items: one, cart: { cart: booking('bob') } }, 'cart', 'cart')))
})
test('no booking for others, in the past, on Saturday or too far ahead', async () => {
  const ann = user('ann')
  await no(setDoc(at(ann), cart('bob')))
  await no(setDoc(at(ann), slot({ cart: { cart: { ...booking('ann'), name: 'bob' } } }, 'cart', 'cart')))
  await no(setDoc(at(ann), slot({ cart: { cart: { ...booking('ann'), notes: 'x'.repeat(201) } } }, 'cart', 'cart')))
  for (const n of [-7, SAT, 400]) await no(setDoc(at(ann, n), cart('ann', n)))
  await no(setDoc(at(ann, DAY, 6), cart('ann'))); await no(setDoc(at(ann, DAY), cart('ann', DAY + 7)))
})
test('only the owner or an admin cancels, and the past stays', async () => {
  const ann = user('ann'), empty = slot({}, 'cart', 'cart')
  await setDoc(at(ann), cart('ann'))
  await no(setDoc(at(user('bob')), empty)); await no(deleteDoc(at(ann)))
  await yes(setDoc(at(ann), empty)); await yes(setDoc(at(user('bob')), cart('bob')))
  await yes(setDoc(at(user('boss')), empty))
  await seed(db => setDoc(at(db, -7), cart('ann', -7)))
  await no(setDoc(at(ann, -7), slot({}, 'cart', 'cart', -7))); await yes(setDoc(at(user('boss'), -7), slot({}, 'cart', 'cart', -7)))
})
