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
const lesson = (bookings, change, n = DAY) => ({ date: day(n), change, bookings, taken: Object.values(bookings).flatMap(b => b.ids) })
const booking = (id, ids = ['cart'], extra) => ({ uid: id, name: id, room: 'א1', ids, ...extra })
const at = (db, n = DAY, i = 0) => doc(db, 'lessons', `${day(n)}_${i}`)
const cart = (id, n) => lesson({ [id]: booking(id) }, id, n)
const seed = fn => env.withSecurityRulesDisabled(c => fn(c.firestore()))

before(async () => { env = await initializeTestEnvironment({ projectId: 'demo-rules', firestore: { rules: readFileSync('tests/firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } }) })
after(() => env.cleanup())
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, 'computers', 'in'), { number: '1', name: 'PC', location: '', status: 'active', inCart: true, notes: '' })
  })
})

test('anonymous, unverified and non-Google logins see nothing', async () => {
  for (const db of [env.unauthenticatedContext().firestore(), user('ann', { email_verified: false }),
    user('boss', { firebase: { sign_in_provider: 'password' } })]) {
    await no(getDocs(collection(db, 'lessons'))); await no(getDocs(collection(db, 'computers')))
    await no(setDoc(at(db), cart('ann')))
  }
})
test('anyone with a Google account can book, but only the admin manages', async () => {
  const ann = user('ann'), boss = user('boss'), pc = db => doc(db, 'computers', 'in')
  await yes(getDocs(collection(ann, 'lessons'))); await yes(setDoc(at(ann), cart('ann')))
  await no(getDoc(doc(ann, 'admin', 'check'))); await yes(getDoc(doc(boss, 'admin', 'check')))
  await no(getDocs(collection(ann, 'computers'))); await yes(getDocs(collection(boss, 'computers')))
  await no(updateDoc(pc(ann), { status: 'maintenance', location: 'ann', notes: 'x' })); await no(deleteDoc(pc(ann)))
  await no(setDoc(doc(ann, 'computers', 'new'), { number: '2', name: 'x', location: '', status: 'active', inCart: true, notes: '' }))
  await yes(updateDoc(pc(boss), { name: 'renamed' }))
  await no(setDoc(doc(ann, 'other', 'x'), { a: 1 }))
  await no(updateDoc(pc(boss), { status: 'nonsense' })); await yes(updateDoc(pc(boss), { status: 'maintenance' }))
})
test('the whole cart can only be taken once', async () => {
  await yes(setDoc(at(user('ann')), cart('ann')))
  const bob = user('bob')
  await no(setDoc(at(bob), cart('bob')))
  await no(setDoc(at(bob), lesson({ ann: booking('ann'), bob: booking('bob', ['3']) }, 'bob')))
  await no(setDoc(at(bob), lesson({ ann: booking('ann'), bob: booking('bob') }, 'bob')))
  await yes(setDoc(at(bob, DAY, 1), cart('bob')))
})
test('nobody takes only part of the cart', async () => {
  const ann = user('ann')
  for (const ids of [['1'], ['1', '2'], ['cart', '1']]) await no(setDoc(at(ann), lesson({ ann: booking('ann', ids) }, 'ann')))
  await yes(setDoc(at(ann), cart('ann')))
  await no(setDoc(at(ann), lesson({ ann: booking('ann', ['1']) }, 'ann')))
})
test('malformed bookings are refused', async () => {
  const ann = user('ann'), tries = [booking('bob'), booking('ann', ['cart'], { name: 'bob' }), booking('ann', ['cart'], { room: 'x'.repeat(41) }), booking('ann', ['cart'], { room: '' }), booking('ann', ['cart'], { room: ' ' }), booking('ann', ['cart'], { notes: 'x' }), { uid: 'ann', name: 'ann', ids: ['cart'] },
    booking('ann', []), booking('ann', ['1', '1']), booking('ann', ['cart', '1']), booking('ann', ['x'.repeat(2000)]), booking('ann', ['1'], { extra: 1 })]
  for (const b of tries) await no(setDoc(at(ann), lesson({ ann: b }, 'ann')))
  for (const n of [-7, SAT, 400]) await no(setDoc(at(ann, n), cart('ann', n)))
  await no(setDoc(at(ann, DAY, 6), cart('ann'))); await no(setDoc(at(ann, DAY), cart('ann', DAY + 7)))
})
test('only the owner or the admin cancels, and the past stays', async () => {
  const ann = user('ann'), bob = user('bob'), empty = lesson({}, 'ann')
  await setDoc(at(ann), cart('ann'))
  await no(setDoc(at(bob), empty)); await no(deleteDoc(at(ann))); await no(setDoc(at(ann), { ...empty, taken: ['cart'] }))
  await yes(setDoc(at(ann), empty)); await yes(setDoc(at(bob), cart('bob')))
  await yes(setDoc(at(user('boss')), lesson({}, 'bob')))
  await seed(db => setDoc(at(db, -7), cart('ann', -7)))
  await no(setDoc(at(ann, -7), lesson({}, 'ann', -7))); await yes(setDoc(at(user('boss'), -7), lesson({}, 'ann', -7)))
})
test('only the owner changes the class, and not in the past', async () => {
  const ann = user('ann'), noted = n => lesson({ ann: booking('ann', ['cart'], { room: 'ב2' }) }, 'ann', n)
  await yes(setDoc(at(ann), cart('ann'))); await yes(setDoc(at(ann), noted()))
  for (const other of [user('bob'), user('boss')]) await no(setDoc(at(other), cart('ann')))
  await no(setDoc(at(user('bob')), lesson({ ann: booking('bob') }, 'ann')))
  await no(setDoc(at(ann), { ...cart('ann'), taken: [] }))
  await seed(db => setDoc(at(db, -7), cart('ann', -7)))
  await no(setDoc(at(ann, -7), noted(-7)))
})
test('everyone reads the list of classes, only the admin writes it', async () => {
  const rooms = db => doc(db, 'settings', 'rooms'), ann = user('ann'), boss = user('boss')
  await no(setDoc(rooms(ann), { rooms: ['א1'] })); await yes(setDoc(rooms(boss), { rooms: ['א1', 'ספרייה'] }))
  await yes(getDoc(rooms(ann))); await no(getDoc(rooms(env.unauthenticatedContext().firestore())))
  await no(setDoc(rooms(boss), { rooms: [] })); await no(setDoc(rooms(boss), { rooms: ['א1'], x: 1 }))
})
test('a booking from before classes were asked for can still be cancelled or given a class', async () => {
  const ann = user('ann'), old = { uid: 'ann', name: 'ann', notes: 'x', ids: ['cart'] }
  await seed(db => setDoc(at(db), lesson({ ann: old }, 'ann')))
  await yes(setDoc(at(ann), cart('ann')))
  await seed(db => setDoc(at(db), lesson({ ann: old }, 'ann')))
  await yes(setDoc(at(ann), lesson({}, 'ann')))
})
test('a blocked account sees and books nothing until it is unblocked', async () => {
  const ann = user('ann'), boss = user('boss'), block = (db, id) => doc(db, 'blocked', id), who = { name: 'ann', email: 'ann@example.com' }
  await yes(setDoc(at(ann), cart('ann')))
  await no(setDoc(block(ann, 'bob'), who)); await no(setDoc(block(boss, 'boss'), who)); await yes(setDoc(block(boss, 'ann'), who))
  await yes(getDoc(block(ann, 'ann'))); await no(getDoc(block(user('bob'), 'ann'))); await no(getDocs(collection(ann, 'blocked')))
  await no(getDocs(collection(ann, 'lessons'))); await no(setDoc(at(ann, DAY, 1), cart('ann'))); await no(setDoc(at(ann), lesson({}, 'ann')))
  await no(deleteDoc(block(ann, 'ann'))); await yes(setDoc(at(boss), lesson({}, 'ann')))
  await yes(deleteDoc(block(boss, 'ann'))); await yes(setDoc(at(ann, DAY, 1), cart('ann')))
})
test('only the admin sees who signed in, and nobody signs in as someone else', async () => {
  const ann = user('ann'), me = { name: 'ann', email: 'ann@example.com' }, p = (db, id) => doc(db, 'people', id)
  await yes(setDoc(p(ann, 'ann'), me)); await no(setDoc(p(ann, 'bob'), me)); await no(setDoc(p(ann, 'ann'), { ...me, name: 'bob' }))
  await no(getDocs(collection(ann, 'people'))); await yes(getDocs(collection(user('boss'), 'people')))
})
