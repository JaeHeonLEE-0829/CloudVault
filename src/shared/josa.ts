// Korean particles after a quoted name: which form fits depends on the last sound of the name. One rule for every
// text of the app (main process and windows alike).

/** How a name ends, as it is read aloud: without a final consonant, with ㄹ, with another final, or not known. */
type LastSound = 'vowel' | 'rieul' | 'final' | 'unknown'

/** Digits by their Korean reading: 영 삼 육 end in a final other than ㄹ; 일 칠 팔 in ㄹ; 이 사 오 구 in a vowel. */
const DIGIT_SOUND: Record<string, LastSound> = {
  '0': 'final',
  '1': 'rieul',
  '2': 'vowel',
  '3': 'final',
  '4': 'vowel',
  '5': 'vowel',
  '6': 'final',
  '7': 'rieul',
  '8': 'rieul',
  '9': 'vowel'
}

/** The last character decides: a Hangul syllable by its final, a digit by its reading; anything else is not known. */
function lastSound(name: string): LastSound {
  const last = [...name].pop()
  if (last === undefined) return 'unknown'
  const code = last.codePointAt(0) as number
  if (code >= 0xac00 && code <= 0xd7a3) {
    const final = (code - 0xac00) % 28
    return final === 0 ? 'vowel' : final === 8 ? 'rieul' : 'final'
  }
  return DIGIT_SOUND[last] ?? 'unknown'
}

/**
 * '‘<name>’' plus the right 로 form for its last character: no final or ㄹ final -> 로, other final -> 으로; a last digit
 * is read aloud (0, 3, 6 -> 으로); any other last character -> (으)로. An empty name is the vault's top: '‘보관함’으로'.
 */
export function withRo(name: string): string {
  if (name === '') return '‘보관함’으로'
  const sound = lastSound(name)
  const particle = sound === 'unknown' ? '(으)로' : sound === 'final' ? '으로' : '로'
  return `‘${name}’${particle}`
}

/**
 * '‘<name>’' plus 을 or 를 by the same rule: a final consonant (ㄹ too) -> 을, none -> 를; a last digit is read aloud
 * (0, 1, 3, 6, 7, 8 -> 을); any other last character -> 을(를). An empty name is the vault's top: '‘보관함’을'.
 */
export function withEul(name: string): string {
  if (name === '') return '‘보관함’을'
  const sound = lastSound(name)
  const particle = sound === 'unknown' ? '을(를)' : sound === 'vowel' ? '를' : '을'
  return `‘${name}’${particle}`
}
