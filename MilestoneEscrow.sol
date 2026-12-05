// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title MilestoneEscrow
/// @notice Aşama (milestone) bazlı freelancer escrow'u.
///         Müşteri tüm aşamaların parasını kilitler. Her aşama için:
///         teslim -> onay | itiraz | sessizlik (süre dolunca otomatik ödeme).
/// @dev Hackathon demosu içindir, testnet'te kullanın. Denetlenmemiştir.
contract MilestoneEscrow {
    enum State { Pending, Submitted, Disputed, Released, Resolved, Reclaimed }

    struct Milestone {
        uint256 amount;
        uint256 deposit;       // itiraz depozitosu (itiraz eden müşteri yatırır)
        bytes32 deliveryHash;  // teslim edilen işin hash'i
        uint64 deadline;       // freelancer'ın teslim için son tarihi
        uint64 submittedAt;
        uint64 disputedAt;
        State state;
    }

    struct Deal {
        address client;
        address freelancer;
        address arbiter;
        uint64 reviewPeriod;   // teslimden sonra müşterinin onay/itiraz süresi
    }

    uint256 public constant MAX_MILESTONES = 20;
    uint256 public constant DISPUTE_DEPOSIT_BPS = 1000; // aşama tutarının %10'u
    uint64 public constant ARBITER_TIMEOUT = 14 days;

    uint256 public dealCount;
    mapping(uint256 => Deal) public deals;
    mapping(uint256 => Milestone[]) internal milestones;
    mapping(address => uint256) public balances; // çekilebilir bakiye (pull pattern)

    event DealCreated(uint256 indexed id, address indexed client, address indexed freelancer, address arbiter, uint256 total);
    event Submitted(uint256 indexed id, uint256 indexed idx, bytes32 deliveryHash);
    event Approved(uint256 indexed id, uint256 indexed idx, uint256 amount);
    event AutoReleased(uint256 indexed id, uint256 indexed idx, uint256 amount);
    event Disputed(uint256 indexed id, uint256 indexed idx, uint256 deposit);
    event Resolved(uint256 indexed id, uint256 indexed idx, uint16 freelancerShareBps);
    event Reclaimed(uint256 indexed id, uint256 indexed idx, uint256 amount);

    // ---------- deal oluşturma ----------

    /// @notice Müşteri tüm aşamaların toplamını yatırarak deal açar.
    function createDeal(
        address freelancer,
        address arbiter,
        uint64 reviewPeriod,
        uint256[] calldata amounts,
        uint64[] calldata deadlines
    ) external payable returns (uint256 id) {
        require(freelancer != address(0) && freelancer != msg.sender, "bad freelancer");
        require(arbiter != address(0) && arbiter != msg.sender && arbiter != freelancer, "bad arbiter");
        require(reviewPeriod > 0, "bad review period");
        require(amounts.length > 0 && amounts.length <= MAX_MILESTONES, "bad milestone count");
        require(deadlines.length == amounts.length, "length mismatch");

        id = dealCount++;
        {
            Deal storage d = deals[id];
            d.client = msg.sender;
            d.freelancer = freelancer;
            d.arbiter = arbiter;
            d.reviewPeriod = reviewPeriod;
        }

        uint256 total = _addMilestones(id, amounts, deadlines);
        require(msg.value == total, "funding mismatch");
        emit DealCreated(id, msg.sender, freelancer, arbiter, total);
    }

    function _addMilestones(
        uint256 id,
        uint256[] calldata amounts,
        uint64[] calldata deadlines
    ) internal returns (uint256 total) {
        for (uint256 i = 0; i < amounts.length; i++) {
            require(amounts[i] > 0, "zero amount");
            require(deadlines[i] > block.timestamp, "deadline in past");
            total += amounts[i];
            Milestone storage m = milestones[id].push();
            m.amount = amounts[i];
            m.deadline = deadlines[i];
        }
    }

    // ---------- freelancer ----------

    /// @notice Aşamayı teslim eder. Aşamalar sırayla ilerler.
    function submit(uint256 id, uint256 idx, bytes32 deliveryHash) external {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(msg.sender == d.freelancer, "not freelancer");
        require(m.state == State.Pending, "not pending");
        if (idx > 0) {
            State prev = milestones[id][idx - 1].state;
            require(prev == State.Released || prev == State.Resolved, "previous milestone unsettled");
        }

        m.deliveryHash = deliveryHash;
        m.submittedAt = uint64(block.timestamp);
        m.state = State.Submitted;
        emit Submitted(id, idx, deliveryHash);
    }

    /// @notice Müşteri süre içinde yanıt vermezse ödeme otomatik olarak freelancer'a açılır.
    function claimAfterTimeout(uint256 id, uint256 idx) external {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(m.state == State.Submitted, "not submitted");
        require(block.timestamp > m.submittedAt + d.reviewPeriod, "review period active");

        m.state = State.Released;
        balances[d.freelancer] += m.amount;
        emit AutoReleased(id, idx, m.amount);
    }

    // ---------- müşteri ----------

    function approve(uint256 id, uint256 idx) external {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(msg.sender == d.client, "not client");
        require(m.state == State.Submitted, "not submitted");

        m.state = State.Released;
        balances[d.freelancer] += m.amount;
        emit Approved(id, idx, m.amount);
    }

    /// @notice Süre içinde itiraz. Kötü niyetli itirazı caydırmak için depozito gerekir.
    function dispute(uint256 id, uint256 idx) external payable {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(msg.sender == d.client, "not client");
        require(m.state == State.Submitted, "not submitted");
        require(block.timestamp <= m.submittedAt + d.reviewPeriod, "review period over");
        require(msg.value == (m.amount * DISPUTE_DEPOSIT_BPS) / 10000, "wrong deposit");

        m.state = State.Disputed;
        m.deposit = msg.value;
        m.disputedAt = uint64(block.timestamp);
        emit Disputed(id, idx, msg.value);
    }

    /// @notice Freelancer süre içinde teslim etmediyse müşteri aşamanın parasını geri alır.
    function reclaimAfterDeadline(uint256 id, uint256 idx) external {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(msg.sender == d.client, "not client");
        require(m.state == State.Pending, "not pending");
        require(block.timestamp > m.deadline, "deadline not passed");

        m.state = State.Reclaimed;
        balances[d.client] += m.amount;
        emit Reclaimed(id, idx, m.amount);
    }

    // ---------- hakem ----------

    /// @param freelancerShareBps Aşama tutarından freelancer'a giden pay (0-10000).
    ///        Pay %50'den büyükse itiraz depozitosu freelancer'a gider, değilse müşteriye iade edilir.
    function resolve(uint256 id, uint256 idx, uint16 freelancerShareBps) external {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(msg.sender == d.arbiter, "not arbiter");
        require(m.state == State.Disputed, "not disputed");
        require(freelancerShareBps <= 10000, "bad share");
        _settleDispute(id, idx, d, m, freelancerShareBps);
    }

    /// @notice Hakem 14 gün sessiz kalırsa kimse parayı kilitli bırakmasın diye 50/50 böler.
    function resolveAfterArbiterTimeout(uint256 id, uint256 idx) external {
        Deal storage d = deals[id];
        Milestone storage m = _ms(id, idx);
        require(m.state == State.Disputed, "not disputed");
        require(block.timestamp > m.disputedAt + ARBITER_TIMEOUT, "arbiter still has time");
        _settleDispute(id, idx, d, m, 5000);
    }

    function _settleDispute(
        uint256 id,
        uint256 idx,
        Deal storage d,
        Milestone storage m,
        uint16 bps
    ) internal {
        m.state = State.Resolved;

        uint256 toFreelancer = (m.amount * bps) / 10000;
        uint256 toClient = m.amount - toFreelancer;
        if (bps > 5000) {
            toFreelancer += m.deposit;
        } else {
            toClient += m.deposit;
        }

        balances[d.freelancer] += toFreelancer;
        balances[d.client] += toClient;
        emit Resolved(id, idx, bps);
    }

    // ---------- para çekme ----------

    function withdraw() external {
        uint256 amount = balances[msg.sender];
        require(amount > 0, "nothing to withdraw");
        balances[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
    }

    // ---------- view ----------

    function milestoneCount(uint256 id) external view returns (uint256) {
        return milestones[id].length;
    }

    function getMilestone(uint256 id, uint256 idx) external view returns (Milestone memory) {
        return _ms(id, idx);
    }

    function getMilestones(uint256 id) external view returns (Milestone[] memory) {
        require(id < dealCount, "no such deal");
        return milestones[id];
    }

    function _ms(uint256 id, uint256 idx) internal view returns (Milestone storage) {
        require(id < dealCount, "no such deal");
        require(idx < milestones[id].length, "no such milestone");
        return milestones[id][idx];
    }
}
