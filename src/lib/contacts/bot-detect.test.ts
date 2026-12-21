import { describe, expect, it } from 'vitest';

import { isCertainAutoReply, looksLikeAutoReply, scoreBot, type ChatMessage } from './bot-detect';

const T0 = Date.parse('2026-12-02T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const NOW = new Date(T0 + 3600_000);
const us = (s: number, text = 'Hi Asha, your webinar is tonight at 8 PM.'): ChatMessage => ({ sender_type: 'bot', content_type: 'text', content_text: text, created_at: at(s) });
const them = (s: number, text: string, content_type = 'text'): ChatMessage => ({ sender_type: 'customer', content_type, content_text: text, created_at: at(s) });

const GREETING = 'Thank you for contacting Sharma Traders! Please let us know how we can help you.';

describe('scoreBot — bots', () => {
  it('an auto-reply answering every message instantly (bot ↔ bot loop)', () => {
    const m = [us(0), them(1, GREETING), us(30), them(31, GREETING), us(60), them(61, GREETING)];
    expect(scoreBot(m, NOW)).toMatchObject({ bot: true, instant: 3 });
  });

  it('the same long message again and again', () => {
    const away = 'Our systems are currently unavailable. Please try after sometime.';
    const m = [us(0), them(600, away), us(1200), them(1800, away), us(2400), them(3000, away)];
    expect(scoreBot(m, NOW)).toMatchObject({ bot: true, repeats: 3 });
  });

  it('a greeting twice is NOT enough to block the contact (often a real business owner)', () => {
    const m = [us(0), them(300, GREETING), us(900), them(1200, GREETING)];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });
});

describe('scoreBot — people are never flagged', () => {
  it('typing "Want to see testimonials" 3 times (21 Dec 2026 false positive)', () => {
    const m = [us(0), them(60, 'Want to see testimonials'), us(70), them(900, 'Want to see testimonials'), us(910), them(3600, 'Want to see testimonials'), them(3650, 'Yes, show more')];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('a normal back-and-forth', () => {
    const m = [us(0), them(40, 'Hi, what is the fee?'), us(45), them(120, 'Ok and is it online?'), us(125), them(300, 'Thanks')];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('a business auto-reply, but a real person also writes', () => {
    const away = "Thank you for your message. We're unavailable right now, but will respond as soon as possible.";
    const m = [us(0), them(1, away), us(600), them(601, away), them(900, 'Want to know your fee structure')];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('one greeting auto-reply only (once a day) is not a bot', () => {
    expect(scoreBot([us(0), them(1, GREETING)], NOW).bot).toBe(false);
  });

  it('fast button taps (same button twice) never count', () => {
    const m = [us(0), them(1, 'Want to see testimonials', 'interactive'), us(2), them(3, 'Want to see testimonials', 'interactive'), us(4), them(5, 'Want to see testimonials', 'interactive')];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('a person sending the same short message ("ok") many times', () => {
    const m = [us(0), them(60, 'ok'), us(120), them(180, 'ok'), us(240), them(300, 'ok')];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('a long message typed while our reply was being written (lands within 2s once)', () => {
    const m = [us(0), them(30, 'Hello'), us(40), them(41, 'I joined yesterday but the sound was not working, what should I do now?')];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('"[Unsupported message type]" placeholders prove nothing', () => {
    const u = '[Unsupported message type: unsupported]';
    const m = [us(0), them(60, u), us(120), them(180, u), us(240), them(300, u), us(360), them(420, u)];
    expect(scoreBot(m, NOW).bot).toBe(false);
  });

  it('evidence older than 24h no longer counts (e.g. after the tag was removed)', () => {
    const m = [us(0), them(1, GREETING), us(30), them(31, GREETING), us(60), them(61, GREETING)];
    expect(scoreBot(m, new Date(T0 + 25 * 3600_000)).bot).toBe(false);
  });
});

describe('looksLikeAutoReply', () => {
  it('recognises common auto-reply wording', () => {
    for (const t of [
      'Thank you for contacting Airtel Broadband! Please leave your message.',
      'This is an automated message, please do not reply.',
      'We are currently unavailable. Our business hours are 10 AM to 6 PM.',
      "Thank you for your message. We'll get back to you shortly.",
    ]) expect(looksLikeAutoReply(t)).toBe(true);
  });
  it('ordinary messages are not auto-replies', () => {
    for (const t of ['What is the fee?', 'I will join tonight', 'Please call me at 5 PM', 'Thank you so much!']) expect(looksLikeAutoReply(t)).toBe(false);
  });
});

// Real auto-replies seen in the account's inbox (Dec 2026).
describe('isCertainAutoReply — single messages our bot must not answer', () => {
  it('WhatsApp Business greeting / away messages (English, Hindi, Bengali)', () => {
    for (const t of [
      'Thank you for contacting Shree Shyam Enterprises! Please let us know how we can help you.',
      "Thank you for your message. We're unavailable right now, but will respond as soon as possible.",
      'Thank you for your message. We’re unavailable right now, but will respond as soon as possible.',
      'Thank you for contacting Airtel Broadband! Please leave your message.',
      '💥💥💥Thank you for contacting Faraz Automobiles! 💥💥💥 Contact for each and every kind of spare parts',
      'जय श्री कृष्णा **Thank you for contacting Sudarshana Profile Sheets**',
      'Our systems are currently unavailable. Please try after sometime.',
      '💚 KD Mishra | Health & Wellness Coach 🙏 आपका मैसेज मिल गया है। अभी मैं उपलब्ध नहीं हूँ',
      'আপনার বার্তার জন্য ধন্যবাদ। কৌস্তভ এখন উপলব্ধ নেই, তবে যত দ্রুত সম্ভব তিনি সাড়া দেবেন।',
    ]) expect(isCertainAutoReply(t), t).toBe(true);
  });
  it('things real people write are never treated as auto-replies', () => {
    for (const t of [
      'Thank you for contacting me!',
      'Thank you so much, I will join tonight',
      'Want to know your fee structure',
      'I am also willing to join your programme',
      'So mere pass rs nhi hain So mai fee k jankakri chahti hu',
      'Please call me at 5 PM',
      'ok',
      'Thanks for the reminder',
    ]) expect(isCertainAutoReply(t), t).toBe(false);
  });
});
