export const site = {
  name: 'Pocket RTS',
  origin: 'https://pocketrts.com',
  operator: 'BaiJunjie',
  copyrightYear: 2026,
  email: 'bjj19851010@gmail.com',
  game: { name: 'Pocket War', url: 'https://war.pocketrts.com/' },
}

export const principles = [
  { key: 'easy', body: 'easyBody' },
  { key: 'mobile', body: 'mobileBody' },
  { key: 'friends', body: 'friendsBody' },
] as const

export const questions = [
  { question: 'aboutQuestion', answer: 'intro' },
  { question: 'faqPlayModesQuestion', answer: 'faqPlayModesAnswer' },
  { question: 'faqTrainingQuestion', answer: 'faqTrainingAnswer' },
  { question: 'faqWinningQuestion', answer: 'faqWinningAnswer' },
] as const
