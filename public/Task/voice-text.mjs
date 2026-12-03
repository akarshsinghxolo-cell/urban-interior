const vowels = {अ:'a',आ:'aa',इ:'i',ई:'ee',उ:'u',ऊ:'oo',ऋ:'ri',ए:'e',ऐ:'ai',ओ:'o',औ:'au',ऑ:'o',ऍ:'e'};
const marks = {'ा':'aa','ि':'i','ी':'ee','ु':'u','ू':'oo','ृ':'ri','े':'e','ै':'ai','ो':'o','ौ':'au','ॉ':'o','ॅ':'e','्':''};
const consonants = {क:'k',ख:'kh',ग:'g',घ:'gh',ङ:'ng',च:'ch',छ:'chh',ज:'j',झ:'jh',ञ:'ny',ट:'t',ठ:'th',ड:'d',ढ:'dh',ण:'n',त:'t',थ:'th',द:'d',ध:'dh',न:'n',प:'p',फ:'ph',ब:'b',भ:'bh',म:'m',य:'y',र:'r',ल:'l',व:'v',श:'sh',ष:'sh',स:'s',ह:'h',ळ:'l'};
const nukta = {क:'q',ख:'kh',ग:'g',ज:'z',ड:'r',ढ:'rh',फ:'f',य:'y'};
const terms = {है:'hai',हैं:'hain',में:'mein',मैं:'main',नहीं:'nahin',ये:'ye',यह:'yeh',वह:'voh',और:'aur',साइट:'site',एस्टीमेट:'estimate',एस्टिमेट:'estimate',पेमेंट:'payment',डिस्पैच:'dispatch',पाइप:'pipe',वॉलपेपर:'wallpaper',क्लाइंट:'client',अपडेट:'update',डिजाइन:'design',डिज़ाइन:'design',कॉन्ट्रैक्टर:'contractor',पीवीसी:'PVC',सीएनसी:'CNC',एमएस:'MS'};

// shortcut: Roman spelling is rule-based, not a second language model. Review names before saving.
export function romanizeHindi(text) {
  return text.replace(/[।॥]/gu, '.').replace(/[\u0900-\u097f]+/gu, word => {
    if (terms[word]) return terms[word];
    const chars = [...word.normalize('NFD')];
    const units = [];
    for (let i = 0; i < chars.length; i++) {
      const char = chars[i];
      if (consonants[char]) {
        let sound = consonants[char];
        if (chars[i + 1] === '़') { sound = nukta[char] || sound; i++; }
        const explicit = Object.hasOwn(marks, chars[i + 1]);
        units.push({sound, vowel: explicit ? marks[chars[++i]] : 'a', implicit: !explicit});
      } else {
        const sound = vowels[char] ?? ({'ं':'n','ँ':'n','ः':'h','।':'.','॥':'.','ऽ':"'",'ॐ':'om','़':'','्':''}[char]) ??
          (/[०-९]/u.test(char) ? String(char.charCodeAt(0) - 0x0966) : char);
        units.push({sound, vowel: '', implicit: false, standaloneVowel: Boolean(vowels[char])});
      }
    }
    if (units.length > 1 && units.at(-1).implicit) units.at(-1).vowel = '';
    for (let i = units.length - 2; i > 0; i--) {
      if (units[i].implicit && units[i + 1].vowel && (units[i - 1].vowel || units[i - 1].standaloneVowel)) units[i].vowel = '';
    }
    return units.map(unit => unit.sound + unit.vowel).join('');
  });
}
