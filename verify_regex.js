const regex = /^(close|back|pay now|continue|checkout|checkou\s*t|\+|-|\d+)$/;
const inputs = ['Checkout', 'Checkou t', 'checkou t', 'CHECKOU T', 'Checkou   t', 'Drinks'];

inputs.forEach(input => {
    const lower = input.toLowerCase();
    const match = regex.test(lower);
    console.log(`'${input}' -> lower: '${lower}' -> match: ${match}`);
});
