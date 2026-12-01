// A normal return from checkout can arrive without the order ID in the URL.
export function subscriptionToCheck(search, orders) {
  return new URLSearchParams(search).get('subscription')
    || (orders?.[0]?.status === 'pending' ? orders[0].id : null);
}
