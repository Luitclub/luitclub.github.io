'use strict';

// Sunday 5:30 AM in Dibrugarh is exactly midnight UTC. Keep showing
// today's meet-up until the 6 AM IST start, even on a visitor's foreign clock.
(() => {
  const slot = document.querySelector('[data-next-run]');
  if (!slot) return;

  const now = new Date();
  const next = new Date(now);
  next.setUTCHours(0, 0, 0, 0);
  next.setUTCDate(next.getUTCDate() + (7 - next.getUTCDay()) % 7);
  if (now - next >= 30 * 60 * 1000) next.setUTCDate(next.getUTCDate() + 7);

  const date = next.toISOString().slice(0, 10);
  const format = slot.dataset.nextRun;
  const fullDate = format === 'event' || format === 'long';
  const time = document.createElement('time');
  time.dateTime = date + 'T05:30:00+05:30';
  time.textContent = next.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: fullDate ? 'long' : 'short',
    weekday: format === 'short' ? undefined : 'long',
    year: fullDate ? 'numeric' : undefined,
  });
  slot.replaceChildren(time);

  // Only the indexed homepage publishes the event listing so other pages
  // stay out of search results without duplicate event data.
  if (format !== 'event') return;
  const root = 'https://luitclub.github.io/';
  const club = { '@type': 'SportsOrganization', '@id': root + '#the-club', name: 'Luit Club', url: root };
  const monday = new Date(next);
  monday.setUTCDate(monday.getUTCDate() - 6);
  const listing = document.createElement('script');
  listing.type = 'application/ld+json';
  listing.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SportsEvent',
    '@id': root + '#sunday-' + date,
    url: root,
    mainEntityOfPage: { '@id': root + '#page' },
    name: 'Luit Club Sunday 5K',
    sport: 'Running',
    description: 'Meet at Chowkidinghee Field in Dibrugarh at 5:30 AM for a group warm-up. Walk, jog or run 5 km from 6 AM. All paces are welcome.',
    image: [root + 'images/rain-run.jpeg', root + 'images/club4.jpg'],
    startDate: time.dateTime,
    endDate: date + 'T07:00:00+05:30',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    isAccessibleForFree: true,
    location: {
      '@type': 'Place',
      '@id': root + '#location',
      name: 'Chowkidinghee Field',
      address: {
        '@type': 'PostalAddress',
        addressLocality: 'Dibrugarh',
        addressRegion: 'Assam',
        addressCountry: 'IN',
      },
    },
    organizer: club,
    performer: club,
    offers: {
      '@type': 'Offer',
      price: 0,
      priceCurrency: 'INR',
      availability: 'https://schema.org/InStock',
      validFrom: monday.toISOString().slice(0, 10) + 'T00:00:00+05:30',
      url: root + 'register',
    },
  });
  document.head.appendChild(listing);
})();
