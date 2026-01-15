# Sol Swap

A Solana token swap program built with Anchor framework. This peer-to-peer exchange allows users to create and take token swap offers on the Solana blockchain.

## Features

- **Create Offers**: List Token A for Token B at your desired exchange rate
- **Take Offers**: Browse and execute existing swap offers
- **Secure Escrow**: Tokens are held in program-controlled vaults during swaps
- **PDA Security**: Uses Program Derived Addresses for account management
- **SPL Token Support**: Full compatibility with Solana SPL tokens

## Quick Start

### Prerequisites

- [Anchor Framework](https://book.anchor-lang.com/getting_started/installation.html)
- [Solana CLI](https://docs.solana.com/cli/install-solana-cli-tools)
- [Node.js](https://nodejs.org/) (for testing)

### Build & Deploy

```bash
# Install dependencies
yarn install

# Build the Solana program
anchor build

# Run tests
anchor test

# Deploy to localnet/devnet
anchor deploy
```

### Development

```bash
# Lint code
yarn run lint

# Fix linting issues
yarn run lint:fix
```

## Program Details

- **Program ID**: `BK8PFTkAGSWj41nndYVfpQY4rnWU5j6FFXX6tHkZUMEH`
- **Framework**: Anchor v0.31.1
- **Language**: Rust
- **Test Suite**: TypeScript with LiteSVM

## Architecture

### Core Components

- **Offer Account**: Stores swap offer details (maker, token mints, amounts)
- **Vault**: Holds escrowed tokens during swap execution
- **PDA System**: Secure account derivation for offers and vaults

### Smart Contract Functions

1. **`make_offer`**: Create a new token swap offer
2. **`take_offer`**: Execute an existing offer

## Testing

The repository includes comprehensive tests covering:
- Offer creation and execution
- Token transfers and escrow
- Account management and security
- Error handling scenarios

Run tests with:
```bash
anchor test
```

## License

ISC